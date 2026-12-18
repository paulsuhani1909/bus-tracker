import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import make_route


class SimplifyTests(unittest.TestCase):
    def test_collinear_points_are_dropped(self):
        pts = [[18.5 + i * 0.001, 73.8] for i in range(20)]  # a straight line north
        out = make_route.simplify(pts)
        self.assertEqual(out, [pts[0], pts[-1]])

    def test_a_corner_is_kept(self):
        pts = [[18.50, 73.80], [18.51, 73.80], [18.51, 73.81]]
        self.assertEqual(len(make_route.simplify(pts)), 3)

    def test_small_wiggle_is_removed_but_big_one_kept(self):
        wiggle = [[18.5, 73.8], [18.5005, 73.800005], [18.501, 73.8]]  # about 0.5 m off the line
        self.assertEqual(len(make_route.simplify(wiggle, 4)), 2)
        big = [[18.5, 73.8], [18.5005, 73.8003], [18.501, 73.8]]       # about 30 m off the line
        self.assertEqual(len(make_route.simplify(big, 4)), 3)

    def test_short_inputs(self):
        self.assertEqual(make_route.simplify([[1, 2]]), [[1, 2]])
        self.assertEqual(make_route.simplify([[1, 2], [3, 4]]), [[1, 2], [3, 4]])


class ParseTests(unittest.TestCase):
    def test_osrm_lon_lat_becomes_lat_lon(self):
        data = {"code": "Ok", "routes": [{"geometry": {"coordinates": [[73.8, 18.5], [73.9, 18.6]]}}]}
        self.assertEqual(make_route.parse_route(data), [[18.5, 73.8], [18.6, 73.9]])

    def test_error_codes_raise(self):
        with self.assertRaises(ValueError):
            make_route.parse_route({"code": "NoRoute", "message": "Impossible route"})
        with self.assertRaises(ValueError):
            make_route.parse_route({"code": "Ok", "routes": []})

    def test_url_format(self):
        url = make_route.route_url("https://x.test/", [(18.5, 73.8), (18.6, 73.9)])
        self.assertTrue(url.startswith("https://x.test/route/v1/driving/73.800000,18.500000;73.900000,18.600000?"))
        self.assertIn("geometries=geojson", url)


CONFIG = {
    "stops": {"A": [18.5, 73.8], "B": [18.6, 73.9], "C": [18.5, 73.9]},
    "routes": {"R1": ["A", "B", "C"]},
}


class BuildTests(unittest.TestCase):
    def test_route_visits_stops_in_order_and_returns_to_start(self):
        seen = {}

        def fake(base, points):
            seen["points"] = points
            return [list(p) for p in points]

        routes = make_route.build_routes(CONFIG, "x", fetch=fake)
        self.assertEqual(seen["points"], [(18.5, 73.8), (18.6, 73.9), (18.5, 73.9), (18.5, 73.8)])
        self.assertEqual(routes["R1"][0], [18.5, 73.8])
        self.assertNotEqual(routes["R1"][-1], routes["R1"][0])  # closing duplicate removed

    def test_unknown_stop_and_short_route_are_rejected(self):
        with self.assertRaises(ValueError):
            make_route.build_routes({"stops": {}, "routes": {"R": ["A", "B"]}}, "x", fetch=lambda *a: [])
        with self.assertRaises(ValueError):
            make_route.build_routes({"stops": {"A": [1, 2]}, "routes": {"R": ["A"]}}, "x", fetch=lambda *a: [])

    def test_stops_file_is_valid(self):
        config = json.loads((Path(__file__).parent / "stops.json").read_text())
        for name, stop_names in config["routes"].items():
            self.assertGreaterEqual(len(stop_names), 2)
            for s in stop_names:
                lat, lon = config["stops"][s]
                self.assertTrue(-85 < lat < 85 and -180 < lon < 180)


class RouteStopsTests(unittest.TestCase):
    def test_lists_stops_in_driving_order_with_places(self):
        out = make_route.route_stops(CONFIG)
        self.assertEqual(list(out), list(CONFIG["routes"]))
        first = CONFIG["routes"]["R1"][0]
        self.assertEqual(out["R1"][0], {"name": first, "lat": CONFIG["stops"][first][0], "lon": CONFIG["stops"][first][1]})

    def test_real_stops_file_has_two_routes_that_share_stops(self):
        config = json.loads((Path(__file__).parent / "stops.json").read_text())
        self.assertGreaterEqual(len(config["routes"]), 2)
        out = make_route.route_stops(config)
        names = [{s["name"] for s in stops} for stops in out.values()]
        self.assertTrue(names[0] & names[1])


class EndToEndTests(unittest.TestCase):
    def test_script_talks_to_a_routing_server_and_writes_files(self):
        body = {"code": "Ok", "routes": [{"geometry": {"coordinates": [
            [73.8, 18.5], [73.85, 18.5], [73.9, 18.5], [73.9, 18.6], [73.8, 18.5]]}}]}

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                data = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d:
                stops = Path(d, "stops.json")
                stops.write_text(json.dumps(CONFIG))
                out1, out2 = Path(d, "a.json"), Path(d, "b.json")
                stops_out = Path(d, "stops_out.json")
                code = make_route.main(["--stops", str(stops), "--osrm", f"http://127.0.0.1:{srv.server_port}",
                                        "--out", str(out1), str(out2), "--stops-out", str(stops_out)])
                self.assertEqual(code, 0)
                stop_list = json.loads(stops_out.read_text())
                self.assertEqual([s["name"] for s in stop_list["R1"]], list(CONFIG["routes"]["R1"]))
                self.assertEqual(stop_list["R1"][0]["lat"], 18.5)
                routes = json.loads(out1.read_text())
                self.assertEqual(out1.read_text(), out2.read_text())
                self.assertEqual(routes["R1"][0], [18.5, 73.8])
                self.assertEqual(routes["R1"][-1], [18.6, 73.9])   # straight section simplified, loop-closing point dropped
                self.assertEqual(len(routes["R1"]), 3)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_unreachable_server_gives_a_clear_message(self):
        with tempfile.TemporaryDirectory() as d:
            stops = Path(d, "stops.json")
            stops.write_text(json.dumps(CONFIG))
            self.assertEqual(make_route.main(["--stops", str(stops), "--osrm", "http://127.0.0.1:9",
                                              "--out", str(Path(d, "x.json")),
                                              "--stops-out", str(Path(d, "s.json"))]), 1)


if __name__ == "__main__":
    unittest.main()
