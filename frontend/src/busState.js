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
