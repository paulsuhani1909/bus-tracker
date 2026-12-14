# Bus Tracker

Live campus bus tracker. Buses report their position, the server keeps them in
Redis GEO, and a map shows where they are right now.

Built with Rust (Axum), Redis GEO, WebSockets and a React map.

![Bus Tracker map with buses moving along the campus routes](docs/screenshot.png)

**Status:** step 4 of 4. Backend, live updates, simulator and the map are all in.

## Run it

You need Rust ([rustup.rs](https://rustup.rs)) and Docker.

```bash
docker compose up -d          # Redis on port 6380
cargo test                    # unit tests, no Redis needed
cargo run                     # server on http://127.0.0.1:3000
```

## Try it

```bash
# a bus reports where it is
curl -i -X POST http://127.0.0.1:3000/api/location \
  -H 'content-type: application/json' \
  -d '{"bus_id":"bus-1","route":"R1","lat":18.5204,"lon":73.8567,"speed_kmh":22,"heading":90}'

# which buses are within 2 km of a point?
curl 'http://127.0.0.1:3000/api/buses/nearby?lat=18.5204&lon=73.8567&radius_m=2000'
```

A bus that has not reported for 30 seconds disappears from the results.

## Simulate buses

No real GPS needed. The simulator drives fake buses around looping routes and
reports their position every second (needs only Python 3):

```bash
python3 simulator/simulate.py                 # 2 buses on each route
python3 simulator/simulate.py --buses 3 --speed-kmh 40
python3 -m unittest discover -s simulator     # simulator tests
```

Open `web/ws-test.html` to watch the updates arrive.

### Routes on real roads

The stops are in `simulator/stops.json` (names and `[lat, lon]`). This script asks the free
[OSRM](https://project-osrm.org) routing service for the driving route through them, and
writes `simulator/routes.json` and `frontend/src/routes.json` for you:

```bash
python3 simulator/make_route.py
```

It needs internet. Stop coordinates are approximate, and the router snaps each to the nearest
road. To move one, edit it in `stops.json` and run the script again.

## See the map

```bash
cd frontend
npm install
npm run dev                   # open the address it prints (http://localhost:5173)
npm test                      # tests for the bus list logic
```

The map reads the server's `/ws` WebSocket on port 3000. Routes are drawn from
`frontend/src/routes.json`, a copy of `simulator/routes.json`. If you change one, copy it to the other.
Set `VITE_WS_URL` if the server is on another machine.

## Settings

| Variable | Default |
|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6380` |
| `BIND` | `127.0.0.1:3000` |

## How it works

```
simulator ──POST /api/location──▶ Rust (Axum) ──GEOADD──▶ Redis GEO
                                      │
                                      └─ WebSocket /ws ──▶ React + Leaflet map
```

- A bus reports its position. The server stores it in a Redis GEO set, with a 30 second expiry, and pushes it to every connected map.
- `GET /api/buses/nearby` answers "which buses are within N metres of me", using `GEOSEARCH`.
- A new map client gets a snapshot of every bus that is online, then live updates.
- A bus that stops reporting disappears after 30 seconds.

## Plan

1. Backend core: report a position, find buses nearby (this step)
2. Live updates over WebSockets
3. Bus simulator that drives buses along a route
4. React map (Leaflet) showing buses moving
