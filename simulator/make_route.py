"""Builds routes.json so the buses follow real roads.

    python3 simulator/make_route.py

Reads the stops in stops.json and asks the free OSRM routing service
(OpenStreetMap data) for the driving route that visits them in order and then
returns to the first stop. Writes simulator/routes.json and frontend/src/routes.json,
plus frontend/src/stops.json (the stop names and places, used for the arrival times).

The stop coordinates are approximate. The router snaps each one to the nearest
road. To move a stop, edit its [lat, lon] in stops.json (right-click the spot in
Google Maps to copy it) and run this again.

Needs internet. Uses only the Python standard library.
"""
import argparse
import json
import math
import sys
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_OSRM = "https://router.project-osrm.org"


def route_url(base, points):
    """OSRM wants lon,lat pairs joined by semicolons."""
    coords = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)
    return f"{base.rstrip('/')}/route/v1/driving/{coords}?overview=full&geometries=geojson&steps=false"


def fetch_route(base, points, timeout=60):
    """Driving route through points. Returns [[lat, lon], ...]."""
    req = urllib.request.Request(route_url(base, points), headers={"User-Agent": "bus-tracker-demo"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.load(resp)
    return parse_route(data)


def parse_route(data):
    if data.get("code") != "Ok" or not data.get("routes"):
        raise ValueError(f"The routing service could not find a route: {data.get('code')} {data.get('message', '')}".strip())
    return [[lat, lon] for lon, lat in data["routes"][0]["geometry"]["coordinates"]]


def simplify(points, tolerance_m=4.0):
    """Drop points that sit within tolerance_m of a straight line (Douglas-Peucker). Keeps both ends."""
    if len(points) <= 2:
        return [list(p) for p in points]
    lat0, lon0 = points[0]
    kx = 111_320 * math.cos(math.radians(lat0))
    xy = [((lon - lon0) * kx, (lat - lat0) * 110_574) for lat, lon in points]

    def dist(p, a, b):
        (px, py), (ax, ay), (bx, by) = p, a, b
        dx, dy = bx - ax, by - ay
        if dx == 0 and dy == 0:
            return math.hypot(px - ax, py - ay)
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        far, far_d = None, tolerance_m
        for k in range(i + 1, j):
            d = dist(xy[k], xy[i], xy[j])
            if d > far_d:
                far, far_d = k, d
        if far is not None:
            keep[far] = True
            stack += [(i, far), (far, j)]
    return [list(p) for p, k in zip(points, keep) if k]


def build_routes(config, base, fetch=fetch_route, tolerance_m=4.0):
    """{name: [[lat, lon], ...]} for every route in the config. Each route is a loop."""
    stops = config["stops"]
    routes = {}
    for name, stop_names in config["routes"].items():
        missing = [s for s in stop_names if s not in stops]
        if missing:
            raise ValueError(f"Route {name} uses stops that are not defined: {', '.join(missing)}")
        if len(stop_names) < 2:
            raise ValueError(f"Route {name} needs at least 2 stops")
        waypoints = [tuple(stops[s]) for s in stop_names] + [tuple(stops[stop_names[0]])]  # back to the start
        line = simplify(fetch(base, waypoints), tolerance_m)
        if len(line) > 2 and line[0] == line[-1]:
            line = line[:-1]  # the simulator closes the loop itself
        routes[name] = [[round(lat, 6), round(lon, 6)] for lat, lon in line]
    return routes


def route_stops(config):
    """{route: [{"name", "lat", "lon"}, ...]} in driving order, for the map's stop markers."""
    stops = config["stops"]
    return {
        name: [{"name": s, "lat": stops[s][0], "lon": stops[s][1]} for s in stop_names]
        for name, stop_names in config["routes"].items()
    }


def main(argv=None):
    here = Path(__file__).parent
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--stops", default=str(here / "stops.json"))
    p.add_argument("--osrm", default=DEFAULT_OSRM, help="routing server (default %(default)s)")
    p.add_argument("--out", nargs="+", default=[str(here / "routes.json"), str(here.parent / "frontend" / "src" / "routes.json")])
    p.add_argument("--stops-out", default=str(here.parent / "frontend" / "src" / "stops.json"), help="where to write the stop list for the map")
    args = p.parse_args(argv)

    config = json.loads(Path(args.stops).read_text())
    try:
        routes = build_routes(config, args.osrm)
    except (urllib.error.URLError, OSError) as e:
        print(f"Could not reach the routing service ({e}). Check your internet connection and try again.")
        return 1
    except ValueError as e:
        print(e)
        return 1

    text = json.dumps(routes, indent=1)
    for path in args.out:
        Path(path).write_text(text)
    Path(args.stops_out).write_text(json.dumps(route_stops(config), indent=1))
    for name, pts in routes.items():
        print(f"{name}: {len(pts)} points, {' > '.join(config['routes'][name])} > {config['routes'][name][0]}")
    print("Wrote " + ", ".join(args.out + [args.stops_out]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
