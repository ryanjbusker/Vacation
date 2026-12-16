/**
 * Lookup + weight-inversion smoke tests (live Wikipedia for resolve; mocked optional).
 * Run: node planner/server/lookup.test.mjs
 */
import assert from 'node:assert/strict';
import { suggestPrefsForDestination } from '../src/lib/scoring.js';
import { handleLookupRequest } from './discover.js';
import { inferKindFromText, searchPlaceSuggestions } from './wikidata.js';

{
  assert.equal(inferKindFromText('Yosemite National Park'), 'park');
  assert.equal(inferKindFromText('Kyoto — city in Japan'), 'city');
  assert.equal(inferKindFromText('Amalfi Coast UNESCO'), 'heritage');
  console.log('ok: inferKindFromText');
}

{
  const dest = {
    name: 'Test Park',
    country: 'US',
    scores: { sightseeing: 70, hiking: 95, outdoors: 98, city: 10, backpacking: 80 },
    nightlyLodging: 160,
    dailyFood: 55,
    dailyActivities: 40,
    transportIn: 120,
  };
  const s = suggestPrefsForDestination(dest, 4);
  assert.ok(s.prefs.weights.outdoors >= s.prefs.weights.city);
  assert.ok(s.prefs.weights.hiking >= s.prefs.weights.city);
  assert.equal(s.prefs.region, 'US');
  assert.ok(s.prefs.budget >= 400);
  assert.ok(s.match >= 70, `expected strong match, got ${s.match}`);
  assert.match(s.blurb, /Outdoors|Hiking/);
  assert.match(s.blurb, /US/);
  console.log('ok: suggestPrefsForDestination', s.blurb, `match ${s.match}%`);
}

{
  const suggestions = await searchPlaceSuggestions('Yosemite', { limit: 5, timeoutMs: 12000 });
  assert.ok(suggestions.length >= 1, 'expected Wikipedia suggestions for Yosemite');
  assert.ok(
    suggestions.some((s) => /yosemite/i.test(s.wikiTitle || s.title)),
    JSON.stringify(suggestions.map((s) => s.wikiTitle)),
  );
  console.log('ok: searchPlaceSuggestions Yosemite →', suggestions[0].wikiTitle);
}

{
  const suggest = await handleLookupRequest({ query: 'Kyoto', suggestOnly: true });
  assert.ok(suggest.suggestions?.length >= 1);
  console.log('ok: lookup suggest Kyoto →', suggest.suggestions[0].title);
}

{
  const resolved = await handleLookupRequest({ query: 'Yosemite National Park' });
  assert.ok(resolved.destination, resolved.error);
  assert.match(resolved.destination.name, /Yosemite/i);
  assert.ok(resolved.suggested?.prefs?.weights);
  assert.ok(resolved.suggested.match >= 50);
  console.log(
    'ok: lookup Yosemite',
    resolved.destination.name,
    resolved.suggested.blurb,
    `match ${resolved.suggested.match}%`,
  );
}

{
  const resolved = await handleLookupRequest({ wikiTitle: 'Kyoto' });
  assert.ok(resolved.destination, resolved.error);
  assert.match(resolved.destination.name, /Kyoto/i);
  assert.equal(resolved.suggested.prefs.region, 'INTL');
  console.log('ok: lookup Kyoto', resolved.suggested.blurb);
}

{
  const resolved = await handleLookupRequest({ query: 'Amalfi Coast' });
  assert.ok(resolved.destination, resolved.error);
  assert.match(resolved.destination.name, /Amalfi/i);
  console.log('ok: lookup Amalfi', resolved.destination.name, resolved.suggested.blurb);
}

console.log('\nAll lookup tests passed.');
