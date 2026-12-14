import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STALE_MS, agoText, applyMessage, pruneStale, routeColor, routesBounds, routesCenter, sortedBuses,
} from './busState.js';

const bus = (id, route = 'R1', lat = 18.5, lon = 73.8) => ({
  bus_id: id, route, lat, lon, speed_kmh: 30, heading: 90,
});

test('snapshot replaces everything', () => {
  const before = { old: { ...bus('old'), seenAt: 0 } };
  const after = applyMessage(before, { type: 'snapshot', buses: [bus('a'), bus('b')] }, 100);
  assert.deepEqual(Object.keys(after).sort(), ['a', 'b']);
  assert.equal(after.a.seenAt, 100);
});

test('update adds a new bus and moves an existing one', () => {
  let s = applyMessage({}, { type: 'update', bus: bus('a', 'R1', 18.5) }, 10);
  s = applyMessage(s, { type: 'update', bus: bus('b') }, 20);
  s = applyMessage(s, { type: 'update', bus: bus('a', 'R1', 18.6) }, 30);
  assert.equal(Object.keys(s).length, 2);
  assert.equal(s.a.lat, 18.6);
  assert.equal(s.a.seenAt, 30);
  assert.equal(s.b.seenAt, 20);
});

test('update does not change the previous state object', () => {
  const before = { a: { ...bus('a'), seenAt: 1 } };
  applyMessage(before, { type: 'update', bus: bus('b') }, 2);
  assert.deepEqual(Object.keys(before), ['a']);
});

test('unknown or broken messages are ignored', () => {
  const s = { a: { ...bus('a'), seenAt: 1 } };
  assert.equal(applyMessage(s, { type: 'hello' }, 5), s);
  assert.equal(applyMessage(s, { type: 'update' }, 5), s);
  assert.equal(applyMessage(s, { type: 'snapshot', buses: 'no' }, 5), s);
  assert.equal(applyMessage(s, null, 5), s);
});

test('pruneStale drops old buses and keeps recent ones', () => {
  const s = { a: { ...bus('a'), seenAt: 0 }, b: { ...bus('b'), seenAt: STALE_MS } };
  const out = pruneStale(s, STALE_MS + 1);
  assert.deepEqual(Object.keys(out), ['b']);
});

test('pruneStale keeps a bus exactly at the limit and returns the same object if nothing changed', () => {
  const s = { a: { ...bus('a'), seenAt: 0 } };
  assert.equal(pruneStale(s, STALE_MS), s);
});

test('sortedBuses groups by route then id', () => {
  const s = {
    x: { ...bus('r2-1', 'R2'), seenAt: 0 },
    y: { ...bus('r1-2', 'R1'), seenAt: 0 },
    z: { ...bus('r1-1', 'R1'), seenAt: 0 },
  };
  assert.deepEqual(sortedBuses(s).map((b) => b.bus_id), ['r1-1', 'r1-2', 'r2-1']);
});

test('routeColor is stable and returns a colour', () => {
  assert.equal(routeColor('R1'), routeColor('R1'));
  assert.match(routeColor('R7'), /^#[0-9a-f]{6}$/);
});

test('agoText', () => {
  assert.equal(agoText(1000, 1500), 'just now');
  assert.equal(agoText(1000, 8000), '7s ago');
  assert.equal(agoText(9000, 1000), 'just now');
});

test('routesCenter averages the waypoints', () => {
  const c = routesCenter({ A: [[10, 20], [20, 40]] });
  assert.deepEqual(c, [15, 30]);
  assert.equal(routesCenter({}).length, 2);
});

test('routesBounds covers every point', () => {
  const b = routesBounds({ A: [[10, 20], [12, 18]], B: [[11, 25]] });
  assert.deepEqual(b, [[10, 18], [12, 25]]);
  assert.equal(routesBounds({}).length, 2);
});
