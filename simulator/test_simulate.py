import json
import math
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import simulate

SQUARE = [[18.5, 73.85], [18.5, 73.86], [18.51, 73.86], [18.51, 73.85]]


class GeometryTests(unittest.TestCase):
    def test_haversine_known_distance(self):
        # 0.01 degrees of latitude is about 1.11 km
        self.assertAlmostEqual(simulate.haversine_m([18.5, 73.85], [18.51, 73.85]), 1112, delta=10)

    def test_bearing_directions(self):
        self.assertAlmostEqual(simulate.bearing_deg([18.5, 73.85], [18.6, 73.85]), 0, delta=0.5)
        self.assertAlmostEqual(simulate.bearing_deg([18.5, 73.85], [18.5, 73.95]), 90, delta=0.5)
        self.assertAlmostEqual(simulate.bearing_deg([18.5, 73.85], [18.4, 73.85]), 180, delta=0.5)
        self.assertAlmostEqual(simulate.bearing_deg([18.5, 73.85], [18.5, 73.75]), 270, delta=0.5)


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.route = simulate.Route("T", SQUARE)

    def test_starts_at_first_waypoint_heading_east(self):
        lat, lon, heading = self.route.position_at(0)
        self.assertAlmostEqual(lat, 18.5)
        self.assertAlmostEqual(lon, 73.85)
        self.assertAlmostEqual(heading, 90, delta=0.5)

    def test_loop_wraps_around(self):
        a = self.route.position_at(123)
        b = self.route.position_at(123 + self.route.length_m)
        for x, y in zip(a, b):
            self.assertAlmostEqual(x, y, places=6)

    def test_closes_back_to_start(self):
        lat, lon, _ = self.route.position_at(self.route.length_m - 0.01)
        self.assertAlmostEqual(lat, 18.5, places=4)
        self.assertAlmostEqual(lon, 73.85, places=4)

    def test_every_position_stays_inside_the_square(self):
        for i in range(0, int(self.route.length_m), 37):
            lat, lon, _ = self.route.position_at(i)
            self.assertTrue(18.5 - 1e-9 <= lat <= 18.51 + 1e-9)
            self.assertTrue(73.85 - 1e-9 <= lon <= 73.86 + 1e-9)

    def test_needs_two_waypoints(self):
        with self.assertRaises(ValueError):
            simulate.Route("bad", [[18.5, 73.85]])


class BusTests(unittest.TestCase):
    def test_buses_are_spread_evenly(self):
        route = simulate.Route("R", SQUARE)
        buses = simulate.make_buses([route], 4)
        self.assertEqual([b.bus_id for b in buses], ["r-bus-1", "r-bus-2", "r-bus-3", "r-bus-4"])
        gaps = [buses[i + 1].distance_m - buses[i].distance_m for i in range(3)]
        for g in gaps:
            self.assertAlmostEqual(g, route.length_m / 4)

    def test_advance_uses_speed(self):
        bus = simulate.Bus("b", simulate.Route("R", SQUARE), 0)
        bus.advance(10, 36)  # 36 km/h is 10 m/s
        self.assertAlmostEqual(bus.distance_m, 100)

    def test_payload_matches_server_fields(self):
        bus = simulate.Bus("b1", simulate.Route("R", SQUARE), 0)
        self.assertEqual(set(bus.payload(30)), {"bus_id", "route", "lat", "lon", "speed_kmh", "heading"})

    def test_routes_file_is_valid(self):
        data = json.loads((Path(__file__).parent / "routes.json").read_text())
        self.assertTrue(data)
        for name, pts in data.items():
            route = simulate.Route(name, pts)
            self.assertGreater(route.length_m, 500)
            for lat, lon in pts:
                self.assertTrue(-85 < lat < 85 and -180 < lon < 180)


class PostTests(unittest.TestCase):
    def test_post_sends_json_to_api_location(self):
        seen = {}

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                seen["path"] = self.path
                seen["key"] = self.headers.get("x-api-key")
                seen["body"] = json.loads(self.rfile.read(int(self.headers["content-length"])))
                self.send_response(204)
                self.end_headers()

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            status = simulate.post(f"http://127.0.0.1:{srv.server_port}", {"bus_id": "b1"})
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertEqual(status, 204)
        self.assertEqual(seen["path"], "/api/location")
        self.assertEqual(seen["body"], {"bus_id": "b1"})
        self.assertIsNone(seen["key"])  # no key given, no header sent

    def test_post_sends_the_api_key_header(self):
        seen = {}

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                seen["key"] = self.headers.get("x-api-key")
                self.rfile.read(int(self.headers["content-length"]))
                self.send_response(204)
                self.end_headers()

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            simulate.post(f"http://127.0.0.1:{srv.server_port}", {"bus_id": "b1"}, "s3cret")
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertEqual(seen["key"], "s3cret")

    def test_main_stops_when_the_key_is_rejected(self):
        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                self.rfile.read(int(self.headers["content-length"]))
                self.send_response(401)
                self.end_headers()

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            code = simulate.main(["--url", f"http://127.0.0.1:{srv.server_port}", "--interval", "0.1"])
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
