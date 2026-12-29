/**
 * Lookup + weight-inversion smoke tests (live Wikipedia for resolve; mocked optional).
 * Run: node planner/server/lookup.test.mjs
 */
import assert from 'node:assert/strict';
import { suggestPrefsForDestination } from '../src/lib/scoring.js';
import { handleLookupRequest } from './discover.js';
import {
  inferKindFromText,
  searchPlaceSuggestions,
  descriptionLooksNonPlace,
  isPlaceInstanceOf,
} from './wikidata.js';

{
  assert.equal(inferKindFromText('Yosemite National Park'), 'park');
  assert.equal(inferKindFromText('Kyoto — city in Japan'), 'city');
  assert.equal(inferKindFromText('Amalfi Coast UNESCO'), 'heritage');
  console.log('ok: inferKindFromText');
}

{
  assert.equal(descriptionLooksNonPlace('Looney Tunes cartoon character'), true);
  assert.equal(isPlaceInstanceOf(['Q95074']), false); // fictional character
  assert.equal(isPlaceInstanceOf(['Q5']), false); // human
  assert.equal(isPlaceInstanceOf(['Q46169']), true); // national park
  assert.equal(isPlaceInstanceOf(['Q515']), true); // city
  assert.equal(isPlaceInstanceOf(['Q95074', 'Q515']), false); // character wins
  console.log('ok: place instance / description filters');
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
  const suggestions = await searchPlaceSuggestions('Yosemite', { limit: 8, timeoutMs: 15000 });
  assert.ok(suggestions.length >= 1, 'expected Wikipedia suggestions for Yosemite');
  assert.ok(
    suggestions.some((s) => /yosemite national park/i.test(s.wikiTitle || s.title)),
    JSON.stringify(suggestions.map((s) => s.wikiTitle)),
  );
  assert.equal(
    suggestions.some((s) => /yosemite sam/i.test(s.wikiTitle || s.title || '')),
    false,
    `Yosemite Sam should be filtered: ${JSON.stringify(suggestions.map((s) => s.wikiTitle))}`,
  );
  assert.equal(
    suggestions.some((s) => /cartoon|fictional character/i.test(s.description || '')),
    false,
  );
  console.log(
    'ok: searchPlaceSuggestions Yosemite (no Sam) →',
    suggestions.map((s) => s.wikiTitle).join(', '),
  );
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
  assert.ok(
    (resolved.destination.scores?.beach || 0) < 20,
    `Kyoto must not get beach weight, got beach=${resolved.destination.scores?.beach}`,
  );
  assert.doesNotMatch(resolved.suggested.blurb || '', /Beach/);
  console.log('ok: lookup Kyoto', resolved.suggested.blurb);
}

{
  const resolved = await handleLookupRequest({ query: 'Amalfi Coast' });
  assert.ok(resolved.destination, resolved.error);
  assert.match(resolved.destination.name, /Amalfi/i);
  assert.ok(
    (resolved.destination.scores?.beach || 0) >= 40,
    `Amalfi should be coastal/beach, got beach=${resolved.destination.scores?.beach}`,
  );
  console.log('ok: lookup Amalfi', resolved.destination.name, resolved.suggested.blurb);
}

console.log('\nAll lookup tests passed.');
