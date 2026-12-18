// Pure helpers for the bus list. No React in here, so they can be tested with `npm test`.

/** A bus that has not reported for this long is dropped. Matches the server's 30 second timeout. */
export const STALE_MS = 30_000;

const ROUTE_COLORS = ['#d81b60', '#0f766e', '#4f46e5', '#f5a524', '#e4572e', '#22a06b'];

/** The same route always gets the same colour. */
export function routeColor(route) {
  let h = 0;
  for (const ch of String(route)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ROUTE_COLORS[h % ROUTE_COLORS.length];
}

/**
 * Apply one server message to the bus state ({ [bus_id]: bus }).
 * "snapshot" replaces everything, "update" adds or moves one bus.
 */
export function applyMessage(state, msg, now) {
  if (msg && msg.type === 'snapshot' && Array.isArray(msg.buses)) {
    const next = {};
    for (const bus of msg.buses) next[bus.bus_id] = { ...bus, seenAt: now };
    return next;
  }
  if (msg && msg.type === 'update' && msg.bus && msg.bus.bus_id) {
    return { ...state, [msg.bus.bus_id]: { ...msg.bus, seenAt: now } };
  }
  return state;
}

/** Remove buses not heard from lately. Returns the same object when nothing changed. */
export function pruneStale(state, now, staleMs = STALE_MS) {
  let changed = false;
  const next = {};
  for (const [id, bus] of Object.entries(state)) {
    if (now - bus.seenAt <= staleMs) next[id] = bus;
    else changed = true;
  }
  return changed ? next : state;
}

/** Buses as a list, grouped by route then by id. */
export function sortedBuses(state) {
  return Object.values(state).sort(
    (a, b) => a.route.localeCompare(b.route) || a.bus_id.localeCompare(b.bus_id),
  );
}

/** "3s ago" style text. */
export function agoText(seenAt, now) {
  const s = Math.max(0, Math.round((now - seenAt) / 1000));
  return s < 2 ? 'just now' : `${s}s ago`;
}

/** Midpoint of every route waypoint, used to centre the map. */
export function routesCenter(routes) {
  const pts = Object.values(routes).flat();
  if (pts.length === 0) return [18.52, 73.85];
  const lat = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const lon = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  return [lat, lon];
}

/** [[south, west], [north, east]] box that contains every route, for fitting the map. */
export function routesBounds(routes) {
  const pts = Object.values(routes).flat();
  if (pts.length === 0) return [[18.5, 73.8], [18.55, 73.9]];
  const lats = pts.map((p) => p[0]);
  const lons = pts.map((p) => p[1]);
  return [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]];
}

// ---- Stops and arrival times -------------------------------------------------------------
// Every route is a closed loop. A bus's place on its route is "how many metres from the
// start of the loop", so the distance to a stop is the gap ahead of the bus, wrapping round.

const KY = 110_574; // metres per degree of latitude
const FALLBACK_KMH = 20; // used when a bus reports that it is not moving

/** Prepare a route (an open list of [lat, lon]) for distance maths. The last point links back to the first. */
export function buildLoop(points) {
  const [lat0, lon0] = points[0];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const toXY = ([lat, lon]) => [(lon - lon0) * kx, (lat - lat0) * KY];
  const toLatLon = ([x, y]) => [lat0 + y / KY, lon0 + x / kx];
  const xy = [...points, points[0]].map(toXY);
  const cum = [0];
  for (let i = 1; i < xy.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  }
  return { xy, cum, length: cum[cum.length - 1], toXY, toLatLon };
}

/** The closest spot on the loop to a [lat, lon]: metres along the loop, how far off it was, and where it is. */
export function projectOnLoop(loop, point) {
  const [px, py] = loop.toXY(point);
  let best = { along: 0, offsetM: Infinity, point: loop.toLatLon(loop.xy[0]) };
  for (let i = 0; i < loop.xy.length - 1; i++) {
    const [ax, ay] = loop.xy[i];
    const [bx, by] = loop.xy[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    if (d < best.offsetM) {
      best = { along: loop.cum[i] + t * Math.sqrt(len2), offsetM: d, point: loop.toLatLon([qx, qy]) };
    }
  }
  return best;
}

/** Seconds until a bus reaches a stop, driving forward round the loop. */
export function etaSeconds(loop, stopAlong, bus) {
  const busAlong = projectOnLoop(loop, [bus.lat, bus.lon]).along;
  let ahead = (((stopAlong - busAlong) % loop.length) + loop.length) % loop.length;
  if (ahead > loop.length - 25) ahead = 0; // it is standing at the stop
  const kmh = bus.speed_kmh >= 5 ? bus.speed_kmh : FALLBACK_KMH;
  return ahead / (kmh / 3.6);
}

/** "arriving", "3 min" and so on. */
export function etaText(seconds) {
  if (seconds < 45) return 'arriving';
  const min = Math.round(seconds / 60);
  return min >= 60 ? '60+ min' : `${Math.max(min, 1)} min`;
}

/**
 * The stops from stops.json that can be shown: only routes that also exist in routes.json.
 * Returns [{ name, point: [lat, lon], routes: ['R1', 'R2'] }] with one entry per stop name.
 * `point` is the spot on the road where buses actually pass, not the typed-in coordinate.
 */
export function stopList(stopsByRoute, routes, loops) {
  const byName = new Map();
  for (const [route, stops] of Object.entries(stopsByRoute)) {
    if (!routes[route] || !loops[route]) continue;
    for (const s of stops) {
      const spot = projectOnLoop(loops[route], [s.lat, s.lon]);
      const entry = byName.get(s.name) || { name: s.name, point: spot.point, routes: [] };
      entry.routes.push(route);
      byName.set(s.name, entry);
    }
  }
  return [...byName.values()];
}

/** Buses heading for a stop, soonest first: [{ bus_id, route, seconds }]. */
export function arrivalsAt(stopName, stopsByRoute, loops, buses) {
  const out = [];
  for (const [route, stops] of Object.entries(stopsByRoute)) {
    const stop = stops.find((s) => s.name === stopName);
    if (!stop || !loops[route]) continue;
    const along = projectOnLoop(loops[route], [stop.lat, stop.lon]).along;
    for (const bus of buses) {
      if (bus.route !== route) continue;
      out.push({ bus_id: bus.bus_id, route, seconds: etaSeconds(loops[route], along, bus) });
    }
  }
  return out.sort((a, b) => a.seconds - b.seconds);
}

// ---- Buses near me -----------------------------------------------------------------------

/** URL for GET /api/buses/nearby. `base` is '' when the page and the server share an address. */
export function nearbyUrl(base, lat, lon, radiusM) {
  const q = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lon.toFixed(6),
    radius_m: String(Math.round(radiusM)),
  });
  return `${base}/api/buses/nearby?${q}`;
}

/** "320 m" or "1.4 km". */
export function distanceText(metres) {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** The [lat, lon] reached after driving `d` metres round a loop (wraps around). */
export function pointAtDistance(loop, d) {
  const x = ((d % loop.length) + loop.length) % loop.length;
  let i = 1;
  while (i < loop.cum.length - 1 && loop.cum[i] < x) i++;
  const seg = loop.cum[i] - loop.cum[i - 1] || 1;
  const f = (x - loop.cum[i - 1]) / seg;
  const [x0, y0] = loop.xy[i - 1];
  const [x1, y1] = loop.xy[i];
  return loop.toLatLon([x0 + (x1 - x0) * f, y0 + (y1 - y0) * f]);
}

/** Simulated buses for demo mode: evenly spaced round each loop at a steady speed. */
export function demoBuses(loops, now, { perRoute = 2, speedKmh = 30 } = {}) {
  const out = {};
  const mps = speedKmh / 3.6;
  for (const [route, loop] of Object.entries(loops)) {
    for (let k = 0; k < perRoute; k++) {
      const id = `${route.toLowerCase()}-bus-${k + 1}`;
      const [lat, lon] = pointAtDistance(loop, (k / perRoute) * loop.length + (mps * now) / 1000);
      out[id] = { bus_id: id, route, lat, lon, speed_kmh: speedKmh, seenAt: now };
    }
  }
  return out;
}

/** Straight-line distance in metres between two [lat, lon] points. */
export function haversineM(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Same answer as the server's nearby search, worked out here (used in demo mode). */
export function nearbyLocal(buses, lat, lon, radiusM) {
  return Object.values(buses)
    .map((b) => ({ bus_id: b.bus_id, route: b.route, distance_m: haversineM([lat, lon], [b.lat, b.lon]) }))
    .filter((b) => b.distance_m <= radiusM)
    .sort((a, b) => a.distance_m - b.distance_m);
}
