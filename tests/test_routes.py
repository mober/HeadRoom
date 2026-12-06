"""Tests für die Endpunkt-Tabelle (headroom/routes.py): Eingabeprüfung, Admin-Schutz, unbekannte Pfade.
Ohne HTTP und ohne Netz – Yahoo-Abfragen werden ersetzt."""
import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-routes-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from headroom import routes
from headroom.routes import NotFound, Request, dispatch


def req(**query):
    return Request("tester", {k: [v] for k, v in query.items()})


class RequestTest(unittest.TestCase):
    def test_symbol(self):
        self.assertEqual(req(symbol="BTC-USD").symbol(), "BTC-USD")
        for bad in ("", "a b", "<script>", "x" * 40):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                req(symbol=bad).symbol()

    def test_symbols_drops_invalid_and_caps(self):
        self.assertEqual(req(symbols="AAPL,<x>,,^GSPC").symbols(), ["AAPL", "^GSPC"])
        many = ",".join(f"S{i}" for i in range(250))
        self.assertEqual(len(req(symbols=many).symbols()), routes.MAX_SYMBOLS)
        self.assertEqual(req().symbols(), [])

    def test_cur(self):
        self.assertEqual(req(cur="eur").cur(), "EUR")
        self.assertEqual(req(cur="EURO").cur(), "")
        self.assertEqual(req().cur(), "")

    def test_arg_default(self):
        self.assertEqual(req().arg("interval", "1d"), "1d")


class DispatchTest(unittest.TestCase):
    def test_unknown_path(self):
        with self.assertRaises(NotFound):
            dispatch("GET", "/api/gibtsnicht", req())
        with self.assertRaises(NotFound):
            dispatch("POST", "/api/chart", req())  # nur GET

    def test_invalid_input_before_any_fetch(self):
        with mock.patch.object(routes, "chart_in") as chart, mock.patch.object(routes, "live_in") as live:
            for path, q in (("/api/chart", {"symbol": "<x>"}), ("/api/chart", {"symbol": "AAPL", "interval": "7y"}),
                            ("/api/live", {"symbol": ""}), ("/api/facts", {"symbol": "a b"}), ("/api/drawings", {})):
                with self.subTest(path=path, q=q), self.assertRaises(ValueError):
                    dispatch("GET", path, req(**q))
            chart.assert_not_called()
            live.assert_not_called()
        with self.assertRaises(ValueError):
            dispatch("POST", "/api/drawings", Request("tester", body={"symbol": "<x>", "drawings": []}))

    def test_valid_input_passed_on(self):
        with mock.patch.object(routes, "chart_in", return_value={"ok": 1}) as chart:
            self.assertEqual(dispatch("GET", "/api/chart", req(symbol="AAPL", interval="1wk", ext="1", cur="eur")), {"ok": 1})
            chart.assert_called_once_with("AAPL", "1wk", True, "EUR")
        with mock.patch.object(routes, "quotes", return_value={}) as q:
            dispatch("GET", "/api/quotes", req(symbols="AAPL,<x>,MSFT"))
            q.assert_called_once_with(["AAPL", "MSFT"], "")

    def test_admin_only(self):
        self.assertEqual(routes.ADMIN_ONLY, {"/api/users"})
        with mock.patch.object(routes, "me_payload", return_value={"role": "user"}), \
                mock.patch.object(routes, "users_list") as ul, mock.patch.object(routes, "users_action") as ua:
            with self.assertRaises(PermissionError):
                dispatch("GET", "/api/users", req())
            with self.assertRaises(PermissionError):
                dispatch("POST", "/api/users", Request("tester", body={"action": "add"}))
            ul.assert_not_called()
            ua.assert_not_called()
        with mock.patch.object(routes, "me_payload", return_value={"role": "admin"}), \
                mock.patch.object(routes, "users_list", return_value={"users": []}):
            self.assertEqual(dispatch("GET", "/api/users", req()), {"users": []})

    def test_search_empty_query(self):
        with mock.patch.object(routes, "search") as s:
            self.assertEqual(dispatch("GET", "/api/search", req(q="  ")), {"query": "", "results": []})
            s.assert_not_called()

    def test_body_limits(self):
        self.assertGreater(routes.BODY_LIMIT["/api/import"], routes.DEFAULT_BODY_LIMIT)
        self.assertIn("/api/import", routes.POST)


if __name__ == "__main__":
    unittest.main()
