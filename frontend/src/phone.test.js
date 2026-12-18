import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPayload, checkInputs, geoErrorText } from '../public/phone.js';

const pos = (over = {}) => ({
  coords: { latitude: 18.6290123456, longitude: 73.7960987654, speed: 5, heading: 123.456, accuracy: 12, ...over },
});

test('payload has exactly the fields the server expects', () => {
  const p = buildPayload(pos(), 'phone-ab12', 'R1');
  assert.deepEqual(Object.keys(p).sort(), ['bus_id', 'heading', 'lat', 'lon', 'route', 'speed_kmh']);
  assert.equal(p.bus_id, 'phone-ab12');
  assert.equal(p.route, 'R1');
  assert.equal(p.lat, 18.629012);
  assert.equal(p.lon, 73.796099);
});

test('speed converts from m/s to km/h and null speed or heading become 0', () => {
  assert.equal(buildPayload(pos({ speed: 10 }), 'b', 'R1').speed_kmh, 36);
  assert.equal(buildPayload(pos({ speed: null, heading: null }), 'b', 'R1').speed_kmh, 0);
  assert.equal(buildPayload(pos({ speed: null, heading: null }), 'b', 'R1').heading, 0);
  assert.equal(buildPayload(pos({ speed: NaN, heading: NaN }), 'b', 'R1').heading, 0);
});

test('form checks match the server rules', () => {
  const ok = { busId: 'phone-1', route: 'R1', server: 'https://x.onrender.com' };
  assert.equal(checkInputs(ok), '');
  assert.notEqual(checkInputs({ ...ok, busId: 'has space' }), '');
  assert.notEqual(checkInputs({ ...ok, busId: '' }), '');
  assert.notEqual(checkInputs({ ...ok, busId: 'x'.repeat(65) }), '');
  assert.notEqual(checkInputs({ ...ok, route: '' }), '');
  assert.notEqual(checkInputs({ ...ok, server: 'x.com' }), '');
});

test('location errors are explained', () => {
  assert.match(geoErrorText({ code: 1 }), /denied/);
  assert.match(geoErrorText({ code: 2 }), /not available/);
  assert.match(geoErrorText({ code: 3 }), /too long/);
  assert.match(geoErrorText(null), /Could not/);
});
