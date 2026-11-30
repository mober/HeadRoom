"""Tests für mehrere Watchlisten: Migration des alten Formats, Listen-Aktionen, Export/Import.
Aufruf: python3 -m unittest discover -s tests   (nutzt ein temporäres Datenverzeichnis, keine Netzzugriffe)"""
import json
import os
import sys
import tempfile
import unittest

TMP = tempfile.mkdtemp(prefix="headroom-test-")
os.environ["WATCHLIST_DATA"] = TMP
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402  (erst nach dem Setzen von WATCHLIST_DATA importieren)

USER = "tester"


def fav_path():
    return os.path.join(server.user_dir(USER), "favorites.json")


def act(**body):
    return server.favorites_action(body, USER)


def item(sym, cls="Aktien", sub=""):
    return {"symbol": sym, "name": sym, "type": "EQUITY", "exchange": "", "cls": cls, "sub": sub, "added": 1}


class ListsTest(unittest.TestCase):
    def setUp(self):
        import shutil
        shutil.rmtree(server.user_dir(USER), ignore_errors=True)

    def write_old(self, items):
        server.write_json(fav_path(), {"items": items})

    def first(self):
        return server.load_favs(USER)["lists"][0]

    # --- Migration
    def test_migration_from_single_list(self):
        self.write_old([item("AAPL"), item("SAP.DE")])
        data = server.load_favs(USER)
        self.assertEqual(len(data["lists"]), 1)
        lst = data["lists"][0]
        self.assertEqual(lst["name"], "Watchlist")
        self.assertRegex(lst["id"], server.LIST_ID_RE)
        self.assertEqual([i["symbol"] for i in lst["items"]], ["AAPL", "SAP.DE"])
        # Sicherung der alten Datei und neues Format auf Platte
        with open(os.path.join(server.user_dir(USER), "favorites.v1.json")) as f:
            self.assertEqual(len(json.load(f)["items"]), 2)
        with open(fav_path()) as f:
            self.assertIn("lists", json.load(f))
        # zweites Laden ändert nichts mehr (gleiche ID)
        self.assertEqual(server.load_favs(USER)["lists"][0]["id"], lst["id"])

    def test_new_user_gets_starter_list(self):
        lst = self.first()
        self.assertEqual(lst["name"], "Watchlist")
        self.assertGreater(len(lst["items"]), 0)

    # --- Listen anlegen, umbenennen, löschen, verschieben
    def test_create_rename_move_delete(self):
        self.write_old([item("AAPL")])
        main = self.first()["id"]
        r = act(action="createList", name="Depot")
        depot = r["created"]
        self.assertEqual([l["name"] for l in r["lists"]], ["Watchlist", "Depot"])
        with self.assertRaises(ValueError):
            act(action="createList", name="depot")  # doppelter Name (ohne Groß/Klein)
        with self.assertRaises(ValueError):
            act(action="createList", name="   ")
        act(action="renameList", list=depot, name="Mein Depot")
        r = act(action="moveList", list=depot, dir="up")
        self.assertEqual([l["name"] for l in r["lists"]], ["Mein Depot", "Watchlist"])
        r = act(action="deleteList", list=depot)
        self.assertEqual([l["id"] for l in r["lists"]], [main])
        with self.assertRaises(ValueError):
            act(action="deleteList", list=main)  # letzte Liste bleibt

    def test_list_limit(self):
        for i in range(server.LIST_MAX - 1):
            act(action="createList", name=f"L{i}")
        with self.assertRaises(ValueError):
            act(action="createList", name="zu viel")

    # --- Titel
    def test_items_are_per_list(self):
        self.write_old([item("AAPL")])
        main = self.first()["id"]
        depot = act(action="createList", name="Depot")["created"]
        r = act(action="add", list=depot, symbol="SAP.DE", name="SAP SE", type="EQUITY")
        by = {l["id"]: [i["symbol"] for i in l["items"]] for l in r["lists"]}
        self.assertEqual(by, {main: ["AAPL"], depot: ["SAP.DE"]})
        # gleicher Titel in zwei Listen erlaubt, Entfernen nur in einer
        act(action="add", list=depot, symbol="AAPL", type="EQUITY")
        r = act(action="remove", list=main, symbol="AAPL")
        by = {l["id"]: [i["symbol"] for i in l["items"]] for l in r["lists"]}
        self.assertEqual(by, {main: [], depot: ["SAP.DE", "AAPL"]})

    def test_copy_and_move_between_lists(self):
        self.write_old([item("AAPL", "Aktien", "Technologie"), item("GC=F", "Rohstoffe")])
        main = self.first()["id"]
        depot = act(action="createList", name="Depot")["created"]
        r = act(action="copyTo", list=main, symbol="AAPL", to=depot)
        by = {l["id"]: l["items"] for l in r["lists"]}
        self.assertEqual([i["symbol"] for i in by[main]], ["AAPL", "GC=F"])
        self.assertEqual(by[depot][0]["sub"], "Technologie")  # Gruppe wird übernommen
        r = act(action="moveTo", list=main, symbol="GC=F", to=depot)
        by = {l["id"]: [i["symbol"] for i in l["items"]] for l in r["lists"]}
        self.assertEqual(by, {main: ["AAPL"], depot: ["AAPL", "GC=F"]})
        # schon vorhanden: kein Duplikat, verschieben entfernt nur in der Quelle
        r = act(action="moveTo", list=main, symbol="AAPL", to=depot)
        by = {l["id"]: [i["symbol"] for i in l["items"]] for l in r["lists"]}
        self.assertEqual(by, {main: [], depot: ["AAPL", "GC=F"]})
        with self.assertRaises(ValueError):
            act(action="copyTo", list=depot, symbol="AAPL", to=depot)

    def test_unknown_list_is_rejected(self):
        self.first()
        with self.assertRaises(ValueError):
            act(action="add", list="deadbeef", symbol="AAPL")
        with self.assertRaises(ValueError):
            act(action="add", symbol="AAPL")  # ohne Liste

    def test_reorder_and_reset_only_touch_one_list(self):
        self.write_old([item("A"), item("B"), item("C")])
        main = self.first()["id"]
        other = act(action="createList", name="Andere")["created"]
        act(action="add", list=other, symbol="X", type="EQUITY")
        r = act(action="reorder", list=main, symbol="C", target="A", pos="before")
        self.assertEqual([i["symbol"] for i in r["lists"][0]["items"]], ["C", "A", "B"])
        r = act(action="reset", list=other)
        by = {l["id"]: [i["symbol"] for i in l["items"]] for l in r["lists"]}
        self.assertEqual(by[main], ["C", "A", "B"])
        self.assertNotIn("X", by[other])

    # --- Export / Import
    def test_export_import_roundtrip(self):
        self.write_old([item("AAPL")])
        depot = act(action="createList", name="Depot")["created"]
        act(action="add", list=depot, symbol="SAP.DE", type="EQUITY")
        exp = server.export_all(USER)
        self.assertEqual(exp["version"], 4)
        self.assertEqual([l["name"] for l in exp["lists"]], ["Watchlist", "Depot"])
        act(action="deleteList", list=depot)
        r = server.import_all(json.loads(json.dumps(exp)), USER)
        self.assertEqual((r["lists"], r["favorites"]), (2, 2))
        lists = server.load_favs(USER)["lists"]
        self.assertEqual([l["id"] for l in lists], [l["id"] for l in exp["lists"]])

    def test_import_old_backup_with_single_list(self):
        r = server.import_all({"favorites": [item("AAPL"), item("AAPL"), item("bad symbol!")], "drawings": {}}, USER)
        self.assertEqual((r["lists"], r["favorites"]), (1, 1))
        lst = self.first()
        self.assertEqual((lst["name"], [i["symbol"] for i in lst["items"]]), ("Watchlist", ["AAPL"]))

    def test_import_renames_duplicate_list_names_and_rejects_garbage(self):
        r = server.import_all({"lists": [{"name": "Depot", "items": []}, {"name": "depot", "items": [item("X")]}]}, USER)
        self.assertEqual([l["name"] for l in server.load_favs(USER)["lists"]], ["Depot", "depot (2)"])
        self.assertEqual(r["favorites"], 1)
        for bad in ({}, {"lists": []}, {"lists": "x"}, {"lists": [{"name": "ohne items"}]}):
            with self.assertRaises(ValueError):
                server.import_all(bad, USER)


def tearDownModule():
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
