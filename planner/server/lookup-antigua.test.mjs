/**
 * Antigua vs Antigua Guatemala lookup disambiguation + ANU airport.
 * Run: node planner/server/lookup-antigua.test.mjs
 */
import assert from 'node:assert/strict';
import { handleLookupRequest, findCuratedMatchForTest } from './discover.js';
import { resolveArrivalAirport } from './airports.js';
import { isNotDrivable, DEFAULT_HOME } from '../src/lib/drive.js';
import { DESTINATIONS } from '../src/data/destinations.js';

assert.equal(DESTINATIONS.find((d) => /antigua/i.test(d.id || '')), undefined);

{
  assert.equal(findCuratedMatchForTest('Antigua Guatemala'), null);
  assert.equal(findCuratedMatchForTest('antigua guatemala'), null);
}

{
  const carib = await handleLookupRequest({ query: 'Antigua', resolve: true, nights: 4 });
  assert.ok(carib.destination, carib.error);
  const name = `${carib.destination.name} ${carib.destination.region || ''}`.toLowerCase();
  assert.match(name, /antigua/);
  assert.doesNotMatch(name, /guatemala/);
  // Prefer Caribbean / Barbuda region when Wikipedia resolves Antigua
  const airport = await resolveArrivalAirport(carib.destination);
  if (airport?.code) {
    // Live Antigua & Barbuda should resolve to ANU; if Wikipedia returned a different Antigua, skip soft
    if (/barbuda|caribbean/i.test(name) || carib.destination.kind === 'island') {
      assert.equal(airport.code, 'ANU');
      assert.equal(airport.island, true);
    }
  }
  const drive = isNotDrivable(carib.destination, DEFAULT_HOME);
  if (/barbuda|caribbean|island/i.test(`${name} ${carib.destination.kind || ''}`)) {
    assert.equal(drive.ok, false);
  }
  console.log('ok: plain Antigua →', carib.destination.name, airport?.code || 'no-airport');
}

{
  const gua = await handleLookupRequest({
    wikiTitle: 'Antigua Guatemala',
    resolve: true,
    nights: 4,
  });
  assert.ok(gua.destination, gua.error);
  assert.match(gua.destination.name, /guatemala/i);
  assert.doesNotMatch(`${gua.destination.region || ''}`, /barbuda/i);
  const airport = await resolveArrivalAirport(gua.destination);
  if (airport?.code) {
    assert.notEqual(airport.code, 'ANU', `Guatemala must not get ANU, got ${airport.code}`);
  }
  console.log('ok: Antigua Guatemala →', gua.destination.name, airport?.code || 'no-airport');
}

console.log('all lookup-antigua tests passed');
