# Bus Tracker

Live campus bus tracker. Buses report their position, the server keeps them in
Redis GEO, and a map shows where they are right now.

Built with Rust (Axum), Redis GEO, WebSockets and a React map.

![Bus Tracker map with buses moving along the campus routes](docs/screenshot-live.png)

**Live demo:** https://bus-tracker-2alz.onrender.com

The demo runs on a free Render instance, so the first load can take about a minute while it wakes up. When no real buses are reporting, the page shows simulated buses (marked "Demo"), so the link always has something moving. Real buses take over as soon as the simulator or a phone starts reporting.

**Status:** working end to end, with tests in CI. Report positions with an API key, find buses
near you, see arrival times at stops, or share your own phone's GPS as a bus.

## Run it

You need Rust ([rustup.rs](https://rustup.rs)) and Docker.

```bash
docker compose up -d                    # Redis on port 6380
cargo test                              # unit tests, no Redis needed
cargo test -- --include-ignored         # plus end-to-end tests against the real Redis
cargo run                               # server on http://127.0.0.1:3000
```

### API key

Anyone could post a fake position, so set a key and the server will require it on
`POST /api/location` (sent as the `X-API-Key` header). Reading buses stays public.

```bash
API_KEY=my-secret cargo run
API_KEY=my-secret python3 simulator/simulate.py      # the simulator sends it for you
```

Without `API_KEY` the server accepts everything and says so at startup. That is fine on your own
machine and not on the internet. The key is compared in constant time.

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
python3 simulator/simulate.py --api-key my-secret     # when the server has an API key
python3 -m unittest discover -s simulator     # simulator tests
```

Open `web/ws-test.html` to watch the updates arrive.

### Routes on real roads

The stops are in `simulator/stops.json` (names and `[lat, lon]`). This script asks the free
[OSRM](https://project-osrm.org) routing service for the driving route through them, and
writes `simulator/routes.json`, `frontend/src/routes.json` and `frontend/src/stops.json` for you.
There are two routes, R1 and R2, and they share the Akurdi and Baner stops:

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
npm test                      # tests for the bus list, arrival times and phone page logic
```

The map reads the server on port 3000 (`/ws` for live updates, `/api/buses/nearby` for the search).
Set `VITE_API_URL` and `VITE_WS_URL` if the server is on another machine.

What the page does:

- **Live buses** on their routes. Switch a route on or off with its button.
- **Buses near me**: pick a distance, then press *My location* or *Pick on map* and click a spot.
  The server answers with `GEOSEARCH`, nearest first, and the map zooms to the search circle.
- **Arrival times**: choose a stop (or click it on the map). Each bus on a route through that stop
  gets an estimate: the distance left along the route divided by its current speed.

Routes and stops are drawn from `frontend/src/routes.json` and `stops.json`, which `make_route.py`
writes. `routes.json` must match `simulator/routes.json`, and CI checks that.

### Use your phone as a bus

`frontend/public/phone.html` (served at `/phone.html`) sends your phone's GPS as a bus. Phones only
allow location on `https://` pages, so use it on the deployed address (or through a tunnel).
Fill in a bus name, the route and the API key, then press *Start sharing*.

## Deploy

One container holds the server and the built map page:

```bash
docker build -t bus-tracker .
docker run --rm -p 3000:3000 -e API_KEY=my-secret \
  -e REDIS_URL=redis://host.docker.internal:6380 bus-tracker     # then open http://localhost:3000
```

`render.yaml` describes the same thing for [Render](https://render.com): a web service plus a Redis
instance, with a random `API_KEY` generated for you. Point the simulator at it with
`--url https://your-app.onrender.com --api-key <the key>`.

## Settings

| Variable | Default |
|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6380` |
| `BIND` | `127.0.0.1:3000`, or `0.0.0.0:$PORT` when `PORT` is set |
| `API_KEY` | none: reports are open |
| `STATIC_DIR` | none. Set it to a built `frontend/dist` to serve the map page from the server |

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

## Built in this order

1. Backend core: report a position, find buses nearby
2. Live updates over WebSockets
3. Bus simulator that drives buses along a route
4. React map (Leaflet) showing buses moving
5. API key, end-to-end tests in CI, nearby search on the map
6. Second route, arrival times, phone GPS, container deploy, redesign

## Limits

GPS is simulated unless you use the phone page. There is one shared API key, not one per bus, and no
rate limiting. Arrival times assume a bus keeps its current speed and ignore stops and traffic.

## License

MIT. See [LICENSE](LICENSE).
