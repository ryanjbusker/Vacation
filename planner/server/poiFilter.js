/**
 * Visitable POI filter — keep beaches, parks, landmarks, museums, viewpoints,
 * trails, marinas, restaurants / food areas. Reject people, teams, offices,
 * events, pandemics, "Tourism in X", and other topic / list articles.
 */

/** Wikidata P31 (and common subclasses) that count as visitable places. */
export const VISITABLE_INSTANCE_QIDS = new Set([
  'Q570116', // tourist attraction
  'Q40080', // beach
  'Q22698', // park
  'Q46169', // national park
  'Q473972', // protected area
  'Q179049', // nature reserve
  'Q839954', // archaeological site
  'Q18247357', // historic site
  'Q33506', // museum
  'Q207694', // art museum
  'Q23413', // castle
  'Q2977', // cathedral
  'Q16970', // church building
  'Q24354', // theatre (venue)
  'Q4989906', // monument
  'Q1081138', // historic building? keep soft
  'Q41176', // building
  'Q3947', // house
  'Q12518', // lighthouse
  'Q44782', // fortification / fort
  'Q57821', // fort
  'Q13219666', // coastal landform
  'Q121359', // coast
  'Q8502', // mountain
  'Q54050', // hill
  'Q23397', // lake
  'Q4022', // river
  'Q355304', // watercourse
  'Q39816', // valley
  'Q191086', // gorge
  'Q80702', // volcano
  'Q23442', // island (as a visit destination, not a political entity alone)
  'Q2972118', // scenic viewpoint / lookout
  'Q11707', // restaurant
  'Q30022', // café
  'Q1778821', // marina
  'Q483110', // stadium (sports venue people may visit — soft)
  'Q515', // city
  'Q486972', // human settlement
  'Q3957', // town
  'Q123705', // neighborhood
  'Q15284', // municipality
  'Q9259', // World Heritage Site
  'Q628179', // hiking trail
  'Q269678', // trail
  'Q50015', // road (scenic drives — soft)
  'Q34442', // road
]);

/** Explicit reject — people, orgs, events, works, political offices. */
export const REJECT_INSTANCE_QIDS = new Set([
  'Q5', // human
  'Q215627', // person
  'Q95074', // fictional character
  'Q15632617', // fictional human
  'Q1656682', // event
  'Q1190554', // occurrence
  'Q13442814', // scholarly article
  'Q4167410', // disambiguation
  'Q43229', // organization
  'Q7278', // political party
  'Q7210356', // political organization
  'Q476028', // association football club / sports club soft
  'Q847017', // sports club
  'Q13393265', // national sports team? often Q6979593
  'Q6979593', // national sports team
  'Q5361749', // cricket team
  'Q2061187', // sports team
  'Q11424', // film
  'Q571', // book
  'Q7725634', // literary work
  'Q35127', // website
  'Q6256', // country — too coarse as a day POI (destination ok, attraction not)
  'Q4164871', // position / office
  'Q294414', // public office
  'Q25713832', // Governor-General
  'Q116', // monarch
  'Q7269', // monarchy
  'Q178473', // pandemic? better title filter
  'Q3241045', // disease outbreak
]);

/**
 * Title / label patterns that are never day-stop attractions.
 * Includes the exact Antigua production failures.
 */
export const NON_VISITABLE_TITLE_RE =
  /\b(covid-?19|pandemic|epidemic|tourism in|history of|geography of|climate of|economy of|demographics of|politics of|foreign relations|national cricket team|national football team|labour party|labor party|legislature|governor-?general|monarchy of|prime minister|cabinet of|constitution of|flag of|coat of arms|list of|disambiguation|election|political party|footballer|cricketer|athlete|politician|singer|actor|actress|bishop|judge)\b/i;

/** Soft positive cues that a title is a place you can visit. */
export const VISITABLE_TITLE_RE =
  /\b(beach|bay|cove|harbour|harbor|dockyard|lookout|heights|viewpoint|overlook|trail|hike|path|park|garden|museum|fort|castle|cathedral|church|temple|ruins|bridge|falls|waterfall|lake|mountain|peak|hill|reef|marina|market|plaza|square|quarter|district|neighborhood|village|plantation|estate|cave|cliff|point|drive|road|bay walk|snorkeling|dive|catamaran|sailing|boardwalk|pier|quay|wharf|lighthouse|windmill|botanical|aquarium|zoo|reserve|sanctuary|nature|national park|heritage|dock|city|hope|ground)\b/i;

/** OSM tags that count as visitable attractions. */
export const VISITABLE_OSM_TOURISM = new Set([
  'attraction',
  'viewpoint',
  'museum',
  'gallery',
  'zoo',
  'aquarium',
  'theme_park',
  'artwork',
  'picnic_site',
  'information',
]);

export const VISITABLE_OSM_LEISURE = new Set([
  'park',
  'nature_reserve',
  'beach_resort',
  'marina',
  'garden',
  'slipway',
]);

export const VISITABLE_OSM_NATURAL = new Set(['beach', 'bay', 'cliff', 'peak', 'volcano', 'cave_entrance']);

export const VISITABLE_OSM_HISTORIC = new Set([
  'castle',
  'fort',
  'ruins',
  'monument',
  'memorial',
  'archaeological_site',
  'manor',
  'church',
  'yes',
]);

/**
 * Fast title-only gate used before Wikidata round-trips.
 */
export function isVisitablePoiTitle(name, { allowCountry = false } = {}) {
  const n = String(name || '').trim();
  if (!n || n.length < 3 || n.length > 90) return false;
  if (NON_VISITABLE_TITLE_RE.test(n)) return false;
  if (/^\d+(st|nd|rd|th)\s+legislature/i.test(n)) return false;
  if (/\([^)]*(cricketer|footballer|politician|athlete|singer|actor)\)/i.test(n)) return false;
  // Bare country names are destinations, not day items.
  if (!allowCountry && /^(antigua and barbuda|barbados|jamaica|trinidad and tobago)$/i.test(n)) {
    return false;
  }
  // Surnames that collide with place nouns (Louise Lake-Tack, Anthony Lake).
  if (/^[A-Z][a-z]+ Lake(-[A-Z][a-z]+)?$/i.test(n)) return false;
  // Likely person names: 2–4 capitalized tokens with no place noun
  // (Norvel Pelle, Vere Bird, Dayonn Harris).
  if (
    /^[A-Z][a-z]+(?:[-'][A-Z][a-z]+)*(?:\s+[A-Z][a-z]+(?:[-'][A-Z][a-z]+)*){1,3}$/.test(n) &&
    !VISITABLE_TITLE_RE.test(n)
  ) {
    return false;
  }
  return true;
}

/**
 * Decide whether a candidate attraction/trail name should appear in an itinerary.
 * Uses title heuristics; optional Wikidata P31 QIDs tighten the call.
 */
export function isVisitablePoi(name, { instances = null, kind = null, osmTags = null } = {}) {
  if (!isVisitablePoiTitle(name)) return false;

  if (osmTags) {
    if (VISITABLE_OSM_TOURISM.has(osmTags.tourism)) return true;
    if (VISITABLE_OSM_LEISURE.has(osmTags.leisure)) return true;
    if (VISITABLE_OSM_NATURAL.has(osmTags.natural)) return true;
    if (osmTags.historic && VISITABLE_OSM_HISTORIC.has(osmTags.historic)) return true;
    if (osmTags.amenity === 'restaurant' || osmTags.amenity === 'cafe' || osmTags.amenity === 'marketplace') {
      return true;
    }
    if (osmTags.route === 'hiking' || osmTags.route === 'foot' || osmTags.highway === 'path') return true;
  }

  if (Array.isArray(instances) && instances.length) {
    const ids = instances.map(String);
    if (ids.some((id) => REJECT_INSTANCE_QIDS.has(id))) {
      // Mixed: allow only if also clearly a tourist attraction / beach / park
      if (!ids.some((id) => VISITABLE_INSTANCE_QIDS.has(id))) return false;
      if (ids.some((id) => ['Q5', 'Q215627', 'Q6979593', 'Q2061187', 'Q5361749'].includes(id))) {
        return false;
      }
    }
    if (ids.some((id) => VISITABLE_INSTANCE_QIDS.has(id))) return true;
    // Unknown P31 with no visitable type — require a place-like title cue
    return VISITABLE_TITLE_RE.test(name);
  }

  if (kind === 'trail' || kind === 'route' || kind === 'path') {
    return VISITABLE_TITLE_RE.test(name) || /\b(trail|hike|path|walk|trek|loop|overlook)\b/i.test(name);
  }

  // No type info: require a positive place cue, or reject bare person-like names
  if (/^[A-Z][a-z]+ Lake(-[A-Z][a-z]+)?$/i.test(name)) return false;
  if (VISITABLE_TITLE_RE.test(name)) return true;
  // Two+ Capitalized words without place cues are often people (Norvel Pelle, Vere Bird)
  if (
    /^[A-Z][a-z]+(?:[-'][A-Z]?[a-z]+)*(?:\s+[A-Z][a-z]+(?:[-'][A-Z]?[a-z]+)*){1,3}$/.test(name) &&
    !VISITABLE_TITLE_RE.test(name)
  ) {
    return false;
  }
  // Parenthetical geographic disambiguators are usually places
  if (/\((Antigua|Barbuda|Antigua and Barbuda)\)/i.test(name) && VISITABLE_TITLE_RE.test(name)) {
    return true;
  }
  if (/\((Antigua|Barbuda)\)/i.test(name) && /\b(Mountain|Peak|Bay|Point|Ground|Hill)\b/i.test(name)) {
    return true;
  }
  return false;
}

/** Exact Antigua bad items from production — used by tests and as a denylist. */
export const ANTIGUA_BAD_ITEMS = [
  'COVID-19 pandemic in Antigua and Barbuda',
  'Tourism in Antigua and Barbuda',
  'Norvel Pelle',
  'Vere Bird',
  'Governor-General of Antigua and Barbuda',
  'Antigua and Barbuda national cricket team',
  'Dayonn Harris',
  'Monarchy of Antigua and Barbuda',
];

export function filterVisitableNames(names, opts = {}) {
  const seen = new Set();
  const out = [];
  for (const raw of names || []) {
    const n = String(raw || '').trim();
    if (!n) continue;
    const key = n.toLowerCase();
    if (seen.has(key)) continue;
    if (!isVisitablePoi(n, opts)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * Infer a day focus label from the items actually scheduled.
 */
export function inferFocusFromItems(items = [], fallback = 'sightseeing') {
  const text = (items || []).join(' ').toLowerCase();
  if (!text.trim()) return fallback;
  // Keep backpacking days labeled backpacking (multi-night trail segments).
  if (fallback === 'backpacking' || /\bbackpacking\b/.test(text)) {
    return 'backpacking';
  }
  // Historic harbour/dockyard/fort first — not "beach" just because a harbour is coastal.
  if (/\b(fort|dockyard|ruins|heritage|landmark|castle|monument|plantation|windmill|naval)\b/.test(text)) {
    return 'sightseeing';
  }
  if (/\b(beach|snorkel(?:ing)?|reef|catamaran|sail(?:ing)?|swim(?:ming)?|resort|spa|sunset|honeymoon|relax|stingray)\b/.test(text)) {
    return 'beach';
  }
  // Scenic drives / roads are outdoors, never trail days.
  const driveOnly =
    /\b(scenic\s+drive|byway|parkway|highway|hwy\.?|\broad\b|\brd\.?\b|\bdrive\b|\bdr\.?\b)/i.test(text) &&
    !/\b(trail|hike|trek|footpath|rainforest walk|nature walk)\b/i.test(text);
  if (driveOnly) return 'outdoors';
  if (/\b(\d+(\.\d+)?\s*mi|trail|hike|trek)\b/.test(text) && !driveOnly) return 'hiking';
  if (/\b(museum|gallery|cathedral|temple|old town|market|neighborhood|district|nightlife|dinner|food)\b/.test(text)) {
    return 'city';
  }
  if (/\b(lookout|viewpoint|park|garden|lake|falls|forest|nature|drive|scenic|heights|road)\b/.test(text)) {
    return 'outdoors';
  }
  return fallback === 'hiking' && driveOnly ? 'outdoors' : fallback;
}
