import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  MapContainer, Marker, Polyline, Rectangle, TileLayer, Tooltip, useMap, useMapEvents,
} from 'react-leaflet';
import routes from './routes.json';
import stopsByRoute from './stops.json';
import { API_URL } from './config.js';
import {
  agoText, arrivalsAt, buildLoop, demoBuses, distanceText, etaText, nearbyLocal, nearbyUrl,
  routeColor, routesBounds, sortedBuses, stopList,
} from './busState.js';
import { useBuses } from './useBuses.js';

const STATUS_TEXT = {
  live: 'Live',
  connecting: 'Connecting...',
  reconnecting: 'Server not reachable. Retrying...',
};
const RADII = [1000, 2000, 5000, 10000];
const SAYS = ['Beep beep!', 'Honk honk!', 'Next stop: fun.', 'Tap a stop to see who is coming.', 'Vroom!'];
const CONFETTI_COLORS = ['#ff7fb7', '#ffd86b', '#6d4fe0', '#2fbf8f', '#4aa8ff'];

/** Square map markers (Leaflet divIcons). */
const stopIcon = (on) =>
  L.divIcon({ className: `sq-stop${on ? ' on' : ''}`, html: '<i></i>', iconSize: [28, 28], iconAnchor: [14, 14] });
const busIcon = (color, on) =>
  L.divIcon({
    className: `sq-bus${on ? ' on' : ''}`,
    html: `<i style="background:${color}"></i>`,
    iconSize: [32, 22],
    iconAnchor: [16, 11],
  });
const pinIcon = L.divIcon({ className: 'sq-pin', html: '<i></i>', iconSize: [18, 18], iconAnchor: [9, 9] });

function Mascot() {
  return (
    <svg width="62" height="50" viewBox="0 0 62 50" aria-hidden="true">
      <rect x="3" y="4" width="56" height="34" fill="#ff7fb7" stroke="#2d2350" strokeWidth="3" />
      <rect x="10" y="10" width="42" height="14" fill="#fff" />
      <rect x="20" y="14" width="6" height="6" fill="#2d2350" />
      <rect x="36" y="14" width="6" height="6" fill="#2d2350" />
      <path d="M25 31 H37" fill="none" stroke="#2d2350" strokeWidth="3" />
      <rect x="10" y="34" width="12" height="12" fill="#2d2350" />
      <rect x="40" y="34" width="12" height="12" fill="#2d2350" />
    </svg>
  );
}

function makeConfetti() {
  return Array.from({ length: 28 }, (_, i) => ({
    id: i,
    style: {
      background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      '--dx': `${Math.round((Math.random() - 0.5) * 520)}px`,
      '--dy': `${Math.round(120 + Math.random() * 360)}px`,
      '--rot': `${Math.round((Math.random() - 0.5) * 900)}deg`,
    },
  }));
}

/** Map box around a point, `radius` metres each way. */
function boxAround(lat, lon, radius) {
  const dLat = radius / 110_574;
  const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [[lat - dLat, lon - dLon], [lat + dLat, lon + dLon]];
}

/** Zooms the map to `bounds` whenever `token` changes. */
function FitTo({ bounds, token }) {
  const map = useMap();
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [30, 30] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  return null;
}

/** While `active`, the next click on the map is reported once. */
function PickSpot({ active, onPick }) {
  useMapEvents({
    click: (e) => {
      if (active) onPick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

export default function App() {
  const { buses: realBuses, status, now } = useBuses();
  const forceDemo = useMemo(() => new URLSearchParams(window.location.search).has('demo'), []);
  const [quietSince, setQuietSince] = useState(null);
  const [hidden, setHidden] = useState({}); // route name -> true when switched off
  const [selected, setSelected] = useState(null); // bus id
  const [selectedStop, setSelectedStop] = useState(null); // stop name
  const [radius, setRadius] = useState(2000);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState(null);
  const [bell, setBell] = useState(false);
  const [party, setParty] = useState(null); // { text, pieces }
  const [honk, setHonk] = useState(0);
  const [say, setSay] = useState(null);
  const near = useRef(new Set()); // buses already announced at the chosen stop
  const bounds = useMemo(() => routesBounds(routes), []);
  const loops = useMemo(
    () => Object.fromEntries(Object.entries(routes).map(([name, pts]) => [name, buildLoop(pts)])),
    [],
  );
  const stops = useMemo(() => stopList(stopsByRoute, routes, loops), [loops]);

  // Demo mode: when the server is up but nobody is reporting, drive simulated buses
  // so the page is never empty. Real buses take over as soon as they appear.
  const realCount = Object.keys(realBuses).length;
  useEffect(() => {
    if (realCount > 0 || status !== 'live') setQuietSince(null);
    else setQuietSince((q) => q ?? Date.now());
  }, [realCount, status]);
  const demo = forceDemo ? realCount === 0 : quietSince !== null && now - quietSince > 5000;
  const buses = useMemo(() => (demo ? demoBuses(loops, now) : realBuses), [demo, loops, now, realBuses]);

  const list = sortedBuses(buses);
  const shown = list.filter((b) => !hidden[b.route]);
  const toggle = (name) => setHidden((h) => ({ ...h, [name]: !h[name] }));
  const arrivals = selectedStop ? arrivalsAt(selectedStop, stopsByRoute, loops, shown) : [];

  // ---- bell: celebrate when a bus reaches the chosen stop ----
  useEffect(() => {
    near.current = new Set();
  }, [selectedStop, bell]);
  useEffect(() => {
    if (!bell || !selectedStop) return;
    for (const a of arrivals) {
      if (a.seconds < 45 && !near.current.has(a.bus_id)) {
        near.current.add(a.bus_id);
        setParty({ text: `${a.bus_id} is at ${selectedStop}!`, pieces: makeConfetti() });
      } else if (a.seconds > 120) {
        near.current.delete(a.bus_id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);
  useEffect(() => {
    if (!party) return undefined;
    const t = setTimeout(() => setParty(null), 2600);
    return () => clearTimeout(t);
  }, [party]);

  function honkNow() {
    setHonk((h) => h + 1);
    setSay(SAYS[Math.floor(Math.random() * SAYS.length)]);
  }

  // ---- buses near a point ----
  async function runSearch(lat, lon, from, r) {
    const id = Date.now();
    setSearch({ id, lat, lon, radius: r, from, status: 'loading', results: [] });
    try {
      let results;
      if (demo) {
        results = nearbyLocal(buses, lat, lon, r);
      } else {
        const res = await fetch(nearbyUrl(API_URL, lat, lon, r));
        if (!res.ok) throw new Error(String(res.status));
        results = await res.json();
      }
      setSearch((s) => (s && s.id === id ? { ...s, status: 'done', results } : s));
    } catch {
      setSearch((s) =>
        s && s.id === id ? { ...s, status: 'error', message: 'The server could not be reached.' } : s,
      );
    }
  }

  function findNearMe() {
    setPicking(false);
    const fail = (message) => setSearch({ id: Date.now(), status: 'error', message, results: [] });
    if (!navigator.geolocation) return fail('This browser cannot read a location. Pick a spot on the map instead.');
    setSearch({ id: Date.now(), status: 'locating', results: [] });
    navigator.geolocation.getCurrentPosition(
      (pos) => runSearch(pos.coords.latitude, pos.coords.longitude, 'gps', radius),
      (err) =>
        fail(
          err.code === 1
            ? 'Location permission was denied. Allow it in the browser settings, or pick a spot on the map.'
            : 'Could not read your location. Pick a spot on the map instead.',
        ),
      { timeout: 10_000 },
    );
  }

  function changeRadius(r) {
    setRadius(r);
    if (search && search.lat != null) runSearch(search.lat, search.lon, search.from, r);
  }

  const searchBounds = search && search.lat != null ? boxAround(search.lat, search.lon, search.radius) : null;

  return (
    <div className="app">
      <aside className="panel">
        <header className="hero">
          <button type="button" key={honk} className={`mascot${honk ? ' wobble' : ''}`} onClick={honkNow} aria-label="Honk the bus mascot">
            <Mascot />
          </button>
          <div className="hero-text">
            <h1>Where&apos;s my bus?</h1>
            <p className={`say ${status}`} role="status">
              {status === 'live' && say ? say : STATUS_TEXT[status]}
            </p>
            {demo && <p className="demo-tag">Demo: simulated buses</p>}
          </div>
        </header>

        <div className="chips" role="group" aria-label="Routes">
          {Object.keys(routes).map((name) => (
            <button
              key={name}
              type="button"
              className="chip"
              style={{ '--c': routeColor(name) }}
              aria-pressed={!hidden[name]}
              onClick={() => toggle(name)}
            >
              {name}
            </button>
          ))}
        </div>

        <section className="card" aria-labelledby="near-h">
          <h2 id="near-h">Buses near me</h2>
          <div className="seg" role="group" aria-label="Search distance">
            {RADII.map((r) => (
              <button key={r} type="button" aria-pressed={radius === r} onClick={() => changeRadius(r)}>
                {r / 1000} km
              </button>
            ))}
          </div>
          <div className="row">
            <button type="button" className="btn primary" onClick={findNearMe}>
              My location
            </button>
            <button
              type="button"
              className="btn"
              aria-pressed={picking}
              onClick={() => setPicking((p) => !p)}
            >
              {picking ? 'Click the map...' : 'Pick on map'}
            </button>
          </div>

          {search && search.status === 'locating' && <p className="note">Finding your location...</p>}
          {search && search.status === 'loading' && <p className="note">Searching...</p>}
          {search && search.status === 'error' && <p className="note bad">{search.message}</p>}
          {search && search.status === 'done' && (
            <div className="well">
              {search.results.length === 0 ? (
                <p className="note">
                  No buses within {search.radius / 1000} km. Try a bigger distance.
                </p>
              ) : (
                <ul className="results">
                  {search.results.map((b) => (
                    <li key={b.bus_id}>
                      <button type="button" onClick={() => setSelected(b.bus_id)}>
                        <span className="dot" style={{ background: routeColor(b.route) }} />
                        <span className="name">{b.bus_id}</span>
                        <span className="meta">{distanceText(b.distance_m)} away</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="link"
                onClick={() => runSearch(search.lat, search.lon, search.from, search.radius)}
              >
                Search again
              </button>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="stops-h">
          <h2 id="stops-h">Arrival times</h2>
          <div className="seg wrap" role="group" aria-label="Stops">
            {stops.map((s) => (
              <button
                key={s.name}
                type="button"
                aria-pressed={selectedStop === s.name}
                onClick={() => setSelectedStop(selectedStop === s.name ? null : s.name)}
              >
                {s.name}
              </button>
            ))}
          </div>
          {selectedStop === null ? (
            <p className="note">Choose a stop, or click one on the map.</p>
          ) : arrivals.length === 0 ? (
            <p className="note">No buses are running on the routes through {selectedStop}.</p>
          ) : (
            <div className="well">
              <p className="well-title">Next buses at {selectedStop}</p>
              <ul className="results">
                {arrivals.map((a) => (
                  <li key={`${a.route}-${a.bus_id}`} className="arrival">
                    <span className="dot" style={{ background: routeColor(a.route) }} />
                    <span className="name">{a.bus_id}</span>
                    <span className={`eta${a.seconds < 45 ? ' soon' : ''}`}>{etaText(a.seconds)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedStop !== null && (
            <button type="button" className="btn bell" aria-pressed={bell} onClick={() => setBell((b) => !b)}>
              {bell ? 'Bell on: I will cheer when a bus arrives' : 'Ring a bell when a bus arrives'}
            </button>
          )}
        </section>

        <section className="card" aria-labelledby="buses-h">
          <h2 id="buses-h">All buses</h2>
          {list.length === 0 ? (
            <p className="note">
              {status === 'live'
                ? 'No buses are reporting right now.'
                : 'Waiting for the server.'}
            </p>
          ) : (
            <ul className="buses">
              {shown.map((b) => (
                <li key={b.bus_id}>
                  <button
                    type="button"
                    aria-pressed={selected === b.bus_id}
                    onClick={() => setSelected(b.bus_id)}
                  >
                    <span className="dot" style={{ background: routeColor(b.route) }} />
                    <span className="name">{b.bus_id}</span>
                    <span className="meta">
                      {b.route} · {Math.round(b.speed_kmh)} km/h · {agoText(b.seenAt, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>

      <div className="map-frame">
        <MapContainer
          bounds={bounds}
          boundsOptions={{ padding: [40, 40] }}
          className={`map${picking ? ' picking' : ''}`}
          scrollWheelZoom
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <PickSpot
            active={picking}
            onPick={(lat, lon) => {
              setPicking(false);
              runSearch(lat, lon, 'map', radius);
            }}
          />
          <FitTo bounds={searchBounds} token={search && search.status === 'done' ? search.id : null} />

          {Object.entries(routes).map(([name, pts]) =>
            hidden[name] ? null : (
              <Polyline
                key={name}
                positions={[...pts, pts[0]]}
                pathOptions={{ color: routeColor(name), weight: 5, opacity: 0.5, bubblingMouseEvents: true }}
              />
            ),
          )}

          {search && search.lat != null && (
            <>
              <Rectangle
                bounds={boxAround(search.lat, search.lon, search.radius)}
                pathOptions={{ color: '#6d4fe0', weight: 3, dashArray: '9 8', fillOpacity: 0.1, interactive: false }}
              />
              <Marker position={[search.lat, search.lon]} icon={pinIcon} interactive={false} />
            </>
          )}

          {stops
            .filter((s) => s.routes.some((r) => !hidden[r]))
            .map((s) => (
              <Marker
                key={s.name}
                position={s.point}
                icon={stopIcon(selectedStop === s.name)}
                eventHandlers={{ click: () => setSelectedStop(s.name) }}
              >
                <Tooltip direction="top" offset={[0, -10]}>
                  {s.name} · {s.routes.join(', ')}
                </Tooltip>
              </Marker>
            ))}

          {shown.map((b) => (
            <Marker
              key={b.bus_id}
              position={[b.lat, b.lon]}
              icon={busIcon(routeColor(b.route), selected === b.bus_id)}
              zIndexOffset={1000}
              eventHandlers={{ click: () => setSelected(b.bus_id) }}
            >
              <Tooltip direction="top" offset={[0, -12]}>
                {b.bus_id} · {Math.round(b.speed_kmh)} km/h
              </Tooltip>
            </Marker>
          ))}
        </MapContainer>
      </div>
      {party && (
        <>
          <div className="banner pop" role="status">{party.text}</div>
          <div className="confetti" aria-hidden="true">
            {party.pieces.map((c) => (
              <span key={c.id} className="conf" style={c.style} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
