import { useMemo, useState } from 'react';
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip } from 'react-leaflet';
import routes from './routes.json';
import { agoText, routeColor, routesBounds, sortedBuses } from './busState.js';
import { useBuses } from './useBuses.js';

const STATUS_TEXT = {
  live: 'Live',
  connecting: 'Connecting...',
  reconnecting: 'Server not reachable. Retrying...',
};

export default function App() {
  const { buses, status, now } = useBuses();
  const [hidden, setHidden] = useState({}); // route name -> true when switched off
  const [selected, setSelected] = useState(null);
  const bounds = useMemo(() => routesBounds(routes), []);

  const list = sortedBuses(buses);
  const shown = list.filter((b) => !hidden[b.route]);
  const toggle = (name) => setHidden((h) => ({ ...h, [name]: !h[name] }));

  return (
    <div className="app">
      <aside className="panel">
        <h1>Bus Tracker</h1>
        <p className={`status ${status}`}>{STATUS_TEXT[status]}</p>

        <div className="chips" role="group" aria-label="Routes">
          {Object.keys(routes).map((name) => (
            <button
              key={name}
              type="button"
              className={`chip${hidden[name] ? ' off' : ''}`}
              style={{ '--c': routeColor(name) }}
              aria-pressed={!hidden[name]}
              onClick={() => toggle(name)}
            >
              {name}
            </button>
          ))}
        </div>

        {list.length === 0 ? (
          <p className="empty">
            {status === 'live'
              ? 'No buses are reporting right now. Start the simulator to see some.'
              : 'Waiting for the server.'}
          </p>
        ) : (
          <ul className="buses">
            {shown.map((b) => (
              <li key={b.bus_id}>
                <button
                  type="button"
                  className={selected === b.bus_id ? 'sel' : ''}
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
      </aside>

      <MapContainer bounds={bounds} boundsOptions={{ padding: [40, 40] }} className="map" scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {Object.entries(routes).map(([name, pts]) =>
          hidden[name] ? null : (
            <Polyline
              key={name}
              positions={[...pts, pts[0]]}
              pathOptions={{ color: routeColor(name), weight: 4, opacity: 0.45 }}
            />
          ),
        )}
        {shown.map((b) => (
          <CircleMarker
            key={b.bus_id}
            center={[b.lat, b.lon]}
            radius={selected === b.bus_id ? 12 : 9}
            pathOptions={{ color: '#ffffff', weight: 3, fillColor: routeColor(b.route), fillOpacity: 1 }}
            eventHandlers={{ click: () => setSelected(b.bus_id) }}
          >
            <Tooltip direction="top" offset={[0, -8]}>
              {b.bus_id} · {Math.round(b.speed_kmh)} km/h
            </Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
