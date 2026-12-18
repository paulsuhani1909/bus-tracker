"""Drives fake buses around looping routes and reports them to the Bus Tracker.

    python3 simulator/simulate.py                 # 2 buses on each route
    python3 simulator/simulate.py --buses 3 --speed-kmh 40
    API_KEY=my-secret python3 simulator/simulate.py   # when the server has an API key

Routes live in routes.json as [lat, lon] waypoints. Each route is a loop: the last
waypoint connects back to the first. Replace them with your own campus coordinates
(right-click a spot in Google Maps to copy its latitude and longitude).
Uses only the Python standard library.
"""
import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

EARTH_RADIUS_M = 6_371_000


def haversine_m(a, b):
    """Distance in metres between two [lat, lon] points."""
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def bearing_deg(a, b):
    """Compass direction from a to b: 0 is north, 90 is east."""
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    dlon = math.radians(b[1] - a[1])
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


class Route:
    def __init__(self, name, waypoints):
        if len(waypoints) < 2:
            raise ValueError(f"route {name} needs at least 2 waypoints")
        self.name = name
        self.points = [tuple(p) for p in waypoints] + [tuple(waypoints[0])]  # close the loop
        self.legs = [haversine_m(self.points[i], self.points[i + 1]) for i in range(len(self.points) - 1)]
        self.length_m = sum(self.legs)

    def position_at(self, distance_m):
        """(lat, lon, heading) after driving distance_m from the start, wrapping around the loop."""
        d = distance_m % self.length_m
        for i, leg in enumerate(self.legs):
            if d <= leg or i == len(self.legs) - 1:
                a, b = self.points[i], self.points[i + 1]
                t = 0.0 if leg == 0 else min(d / leg, 1.0)
                lat = a[0] + (b[0] - a[0]) * t
                lon = a[1] + (b[1] - a[1]) * t
                return lat, lon, bearing_deg(a, b)
            d -= leg


class Bus:
    def __init__(self, bus_id, route, start_m):
        self.bus_id = bus_id
        self.route = route
        self.distance_m = start_m

    def advance(self, seconds, speed_kmh):
        self.distance_m += speed_kmh / 3.6 * seconds

    def payload(self, speed_kmh):
        lat, lon, heading = self.route.position_at(self.distance_m)
        return {
            "bus_id": self.bus_id,
            "route": self.route.name,
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "speed_kmh": speed_kmh,
            "heading": round(heading, 1),
        }


def make_buses(routes, per_route):
    """Spread the buses of each route evenly around its loop."""
    buses = []
    for route in routes:
        for i in range(per_route):
            buses.append(Bus(f"{route.name.lower()}-bus-{i + 1}", route, route.length_m * i / per_route))
    return buses


def post(url, payload, api_key=None):
    headers = {"content-type": "application/json"}
    if api_key:
        headers["x-api-key"] = api_key
    req = urllib.request.Request(
        url.rstrip("/") + "/api/location",
        data=json.dumps(payload).encode(),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=3) as resp:
        return resp.status


def main(argv=None):
    here = Path(__file__).parent
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default="http://127.0.0.1:3000", help="Bus Tracker server (default %(default)s)")
    p.add_argument("--api-key", default=os.environ.get("API_KEY", ""), help="X-API-Key for the server (default: the API_KEY environment variable)")
    p.add_argument("--routes", default=str(here / "routes.json"), help="routes file (default routes.json)")
    p.add_argument("--buses", type=int, default=2, help="buses per route (default %(default)s)")
    p.add_argument("--speed-kmh", type=float, default=30.0, help="bus speed (default %(default)s)")
    p.add_argument("--interval", type=float, default=1.0, help="seconds between reports (default %(default)s)")
    args = p.parse_args(argv)

    if args.buses < 1 or args.speed_kmh <= 0 or args.interval <= 0:
        p.error("--buses, --speed-kmh and --interval must be positive")

    routes = [Route(name, pts) for name, pts in json.loads(Path(args.routes).read_text()).items()]
    buses = make_buses(routes, args.buses)
    print(f"Driving {len(buses)} buses on {len(routes)} routes at {args.speed_kmh:g} km/h. Ctrl+C to stop.")

    failing = False
    last = time.monotonic()
    try:
        while True:
            now = time.monotonic()
            dt, last = now - last, now
            for bus in buses:
                bus.advance(dt, args.speed_kmh)
                try:
                    post(args.url, bus.payload(args.speed_kmh), args.api_key)
                    if failing:
                        print("Server is back.")
                        failing = False
                except urllib.error.HTTPError as e:
                    if e.code == 401:
                        print("The server rejected the API key (401). Pass --api-key or set API_KEY.")
                        return 1
                    print(f"The server answered {e.code} for {bus.bus_id}.")
                except (urllib.error.URLError, OSError) as e:
                    if not failing:
                        print(f"Cannot reach {args.url} ({e}). Will keep trying.")
                        failing = True
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
