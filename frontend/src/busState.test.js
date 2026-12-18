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

// ---- stops, arrivals, nearby ----
import {
  arrivalsAt, buildLoop, distanceText, etaSeconds, etaText, nearbyUrl, projectOnLoop, stopList,
} from './busState.js';

// A rectangle about 1.05 km wide and 1.1 km tall. Corners in order: SW, SE, NE, NW.
const SQUARE = [[18.5, 73.85], [18.5, 73.86], [18.51, 73.86], [18.51, 73.85]];
const loop = buildLoop(SQUARE);
const near = (a, b, pct = 0.02) => assert.ok(Math.abs(a - b) <= Math.abs(b) * pct + 1, `${a} vs ${b}`);

test('loop length is the perimeter', () => {
  near(loop.length, 2 * 1055 + 2 * 1106, 0.03);
});

test('projectOnLoop finds the distance along the route', () => {
  assert.ok(projectOnLoop(loop, [18.5, 73.85]).along < 1);
  near(projectOnLoop(loop, [18.5, 73.86]).along, 1055, 0.03); // SE corner
  near(projectOnLoop(loop, [18.505, 73.86]).along, 1055 + 553, 0.03); // half way up the east side
});

test('projectOnLoop snaps a point that is off the road and says how far off', () => {
  const p = projectOnLoop(loop, [18.5, 73.855]); // on the south side
  const off = projectOnLoop(loop, [18.4995, 73.855]); // about 55 m south of it
  near(off.along, p.along, 0.01);
  assert.ok(off.offsetM > 40 && off.offsetM < 70);
  assert.ok(Math.abs(off.point[0] - 18.5) < 1e-4);
});

test('eta: the bus drives forward to the stop', () => {
  const stopAlong = projectOnLoop(loop, [18.5, 73.86]).along; // SE corner
  const bus = { lat: 18.5, lon: 73.85, speed_kmh: 36 }; // 10 m/s, at the start
  near(etaSeconds(loop, stopAlong, bus), 105.5, 0.03);
});

test('eta: a bus that just passed the stop must go all the way round', () => {
  const stopAlong = projectOnLoop(loop, [18.5, 73.86]).along;
  const bus = { lat: 18.505, lon: 73.86, speed_kmh: 36 }; // half way up the east side
  near(etaSeconds(loop, stopAlong, bus), (loop.length - 553) / 10, 0.03);
});

test('eta: a bus standing at the stop is arriving', () => {
  const stopAlong = projectOnLoop(loop, [18.5, 73.86]).along;
  assert.ok(etaSeconds(loop, stopAlong, { lat: 18.5, lon: 73.86, speed_kmh: 30 }) < 5);
});

test('eta: a stopped bus uses the fallback speed instead of dividing by zero', () => {
  const stopAlong = projectOnLoop(loop, [18.5, 73.86]).along;
  const s = etaSeconds(loop, stopAlong, { lat: 18.5, lon: 73.85, speed_kmh: 0 });
  assert.ok(Number.isFinite(s));
  near(s, 1055 / (20 / 3.6), 0.03);
});

test('etaText', () => {
  assert.equal(etaText(10), 'arriving');
  assert.equal(etaText(60), '1 min');
  assert.equal(etaText(200), '3 min');
  assert.equal(etaText(99999), '60+ min');
});

const STOPS = {
  R1: [{ name: 'A', lat: 18.5, lon: 73.85 }, { name: 'B', lat: 18.5, lon: 73.86 }],
  R2: [{ name: 'B', lat: 18.5, lon: 73.86 }, { name: 'C', lat: 18.51, lon: 73.86 }],
  R9: [{ name: 'Z', lat: 18.51, lon: 73.85 }], // no such route in routes.json
};
const ROUTES = { R1: SQUARE, R2: SQUARE };
const LOOPS = { R1: loop, R2: loop };

test('stopList merges shared stops and skips routes that are not drawn', () => {
  const list = stopList(STOPS, ROUTES, LOOPS);
  assert.deepEqual(list.map((s) => s.name).sort(), ['A', 'B', 'C']);
  assert.deepEqual(list.find((s) => s.name === 'B').routes, ['R1', 'R2']);
});

test('arrivalsAt lists buses of every route through the stop, soonest first', () => {
  const buses = [
    { bus_id: 'r1-a', route: 'R1', lat: 18.5, lon: 73.85, speed_kmh: 36 }, // 105 s away
    { bus_id: 'r2-a', route: 'R2', lat: 18.5, lon: 73.855, speed_kmh: 36 }, // about 53 s away
    { bus_id: 'other', route: 'R3', lat: 18.5, lon: 73.85, speed_kmh: 36 }, // not on these routes
  ];
  const a = arrivalsAt('B', STOPS, LOOPS, buses);
  assert.deepEqual(a.map((x) => x.bus_id), ['r2-a', 'r1-a']);
  assert.ok(a[0].seconds < a[1].seconds);
  assert.deepEqual(arrivalsAt('A', STOPS, LOOPS, [buses[1]]), []); // A is only on R1
});

test('nearbyUrl and distanceText', () => {
  assert.equal(
    nearbyUrl('http://x:3000', 18.5, 73.8, 2000.4),
    'http://x:3000/api/buses/nearby?lat=18.500000&lon=73.800000&radius_m=2000',
  );
  assert.ok(nearbyUrl('', 1, 2, 500).startsWith('/api/buses/nearby?'));
  assert.equal(distanceText(320.4), '320 m');
  assert.equal(distanceText(1460), '1.5 km');
});

test('demo buses stay on the loop, move over time and keep their ids', async () => {
  const { buildLoop, demoBuses, pointAtDistance, projectOnLoop, nearbyLocal } = await import('./busState.js');
  const loop = buildLoop([[18.5, 73.8], [18.5, 73.82], [18.52, 73.82], [18.52, 73.8]]);
  const loops = { R1: loop, R2: loop };
  const a = demoBuses(loops, 0);
  const b = demoBuses(loops, 60_000);
  assert.deepEqual(Object.keys(a).sort(), ['r1-bus-1', 'r1-bus-2', 'r2-bus-1', 'r2-bus-2']);
  assert.notEqual(a['r1-bus-1'].lat + a['r1-bus-1'].lon, b['r1-bus-1'].lat + b['r1-bus-1'].lon);
  for (const bus of Object.values(b)) {
    const p = projectOnLoop(loop, [bus.lat, bus.lon]);
    assert.ok(p.offsetM < 5, `bus is ${p.offsetM} m off the route`);
  }
  // one full lap returns to the start
  const [la, lo] = pointAtDistance(loop, 0);
  const [lb, lp] = pointAtDistance(loop, loop.length);
  assert.ok(Math.abs(la - lb) < 1e-9 && Math.abs(lo - lp) < 1e-9);
  const near = nearbyLocal(a, 18.5, 73.8, 1000);
  assert.ok(near.length > 0 && near.every((x) => x.distance_m <= 1000));
  assert.deepEqual(near, [...near].sort((x, y) => x.distance_m - y.distance_m));
});
