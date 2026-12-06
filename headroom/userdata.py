"""Daten je Benutzer: Watchlisten, Einstellungen, Positionen."""

import math
import os
import re
import secrets
import threading
import time

from .assets import CLASS_ORDER, classify
from .config import DATA
from .storage import SYMBOL_RE, clean_text, read_json, user_dir, write_json

# ---------------------------------------------------------------- Daten je Benutzer
# data/users/<name>/favorites.json, drawings.json, prefs.json
# ---------------------------------------------------------------- Favoriten

fav_lock = threading.RLock()  # RLock: favorites_action → load_favs → template_items

# Standardliste, die einmalig beim ersten Start eingetragen wird (Flag "seeded" in favorites.json).
# Danach gehört die Liste dir: Löschst du alles, erscheinen wieder die Vorschläge statt der Standardliste.
# Crypto: die 7 größten nach Marktkapitalisierung (CoinGecko, Nov. 2026) ohne Stablecoins (USDT, USDC)
# und ohne tokenisierte Kredite (Figure Heloc).
DEFAULT_FAVS = [
    # (Symbol, Name, Typ, Klasse, Untergruppe)
    ("^GSPC", "S&P 500", "INDEX", "Indizes", "USA"),
    ("^NDX", "Nasdaq 100", "INDEX", "Indizes", "USA"),
    ("^DJI", "Dow Jones", "INDEX", "Indizes", "USA"),
    ("^RUT", "Russell 2000", "INDEX", "Indizes", "USA"),
    ("^VIX", "VIX (Volatilität S&P 500)", "INDEX", "Indizes", "USA"),
    ("^GDAXI", "DAX", "INDEX", "Indizes", "Europa"),
    ("^STOXX50E", "Euro Stoxx 50", "INDEX", "Indizes", "Europa"),
    ("^FTSE", "FTSE 100", "INDEX", "Indizes", "Europa"),
    ("^FCHI", "CAC 40", "INDEX", "Indizes", "Europa"),
    ("^N225", "Nikkei 225", "INDEX", "Indizes", "Asien"),
    ("^HSI", "Hang Seng", "INDEX", "Indizes", "Asien"),
    ("000001.SS", "Shanghai Composite", "INDEX", "Indizes", "Asien"),
    ("^BSESN", "Sensex (Indien)", "INDEX", "Indizes", "Asien"),
    ("AAPL", "Apple", "EQUITY", "Aktien", "Technologie"),
    ("MSFT", "Microsoft", "EQUITY", "Aktien", "Technologie"),
    ("NVDA", "Nvidia", "EQUITY", "Aktien", "Technologie"),
    ("GOOGL", "Alphabet (Google)", "EQUITY", "Aktien", "Kommunikation"),
    ("META", "Meta Platforms", "EQUITY", "Aktien", "Kommunikation"),
    ("AMZN", "Amazon", "EQUITY", "Aktien", "Zyklischer Konsum"),
    ("TSLA", "Tesla", "EQUITY", "Aktien", "Zyklischer Konsum"),
    ("GC=F", "Gold", "FUTURE", "Rohstoffe", "Edelmetalle"),
    ("SI=F", "Silber", "FUTURE", "Rohstoffe", "Edelmetalle"),
    ("CL=F", "Rohöl WTI", "FUTURE", "Rohstoffe", "Energie"),
    ("BZ=F", "Rohöl Brent", "FUTURE", "Rohstoffe", "Energie"),
    ("BTC-USD", "Bitcoin", "CRYPTOCURRENCY", "Crypto", ""),
    ("ETH-USD", "Ethereum", "CRYPTOCURRENCY", "Crypto", ""),
    ("BNB-USD", "BNB", "CRYPTOCURRENCY", "Crypto", ""),
    ("XRP-USD", "XRP", "CRYPTOCURRENCY", "Crypto", ""),
    ("SOL-USD", "Solana", "CRYPTOCURRENCY", "Crypto", ""),
    ("TRX-USD", "TRON", "CRYPTOCURRENCY", "Crypto", ""),
    ("HYPE32196-USD", "Hyperliquid", "CRYPTOCURRENCY", "Crypto", ""),
]


def default_items():
    now = int(time.time())
    return [{"symbol": s, "name": n, "type": t, "exchange": "", "cls": c, "sub": sub, "added": now}
            for s, n, t, c, sub in DEFAULT_FAVS]


FAV_FILE = os.path.join(DATA, "favorites.json")
def template_items():
    """Startliste für neue Benutzer: data/favorites.json (beim ersten Mal aus DEFAULT_FAVS angelegt)."""
    with fav_lock:
        data = read_json(FAV_FILE, {"items": []})
        if not isinstance(data, dict) or not isinstance(data.get("items"), list):
            data = {"items": []}
        if not data.get("seeded"):
            have = {it["symbol"] for it in data["items"]}
            data["items"] = [it for it in default_items() if it["symbol"] not in have] + data["items"]
            data["seeded"] = True
            write_json(FAV_FILE, data)
        return [dict(it) for it in data["items"]]


# favorites.json: {"lists": [{"id", "name", "items": [...]}, ...]} – beliebig viele Listen, die Reihenfolge ist die
# Anzeige-Reihenfolge. Ein Titel darf in mehreren Listen stehen (je mit eigener Gruppe). Zeichnungen gelten je Titel
# für alle Listen. Bis Nov. 2026 gab es nur eine Liste ({"items": [...]}) – sie wird beim ersten Laden zur Liste
# "Watchlist" (Sicherung der alten Datei: favorites.v1.json).
LIST_MAX = 50            # Listen je Benutzer
LIST_ITEMS_MAX = 1000    # Titel je Liste
LIST_ID_RE = re.compile(r"^[0-9a-f]{8}$")
DEFAULT_LIST_NAME = "Watchlist"


def new_list_id(taken=()):
    while True:
        lid = secrets.token_hex(4)
        if lid not in taken:
            return lid


def load_favs(user):
    path = os.path.join(user_dir(user), "favorites.json")
    with fav_lock:
        data = read_json(path, None)
        if isinstance(data, dict) and isinstance(data.get("lists"), list) and data["lists"]:
            return data
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            write_json(os.path.join(user_dir(user), "favorites.v1.json"), data)  # altes Format aufheben
            items = data["items"]
        else:
            items = template_items()  # erster Besuch: Startliste übernehmen
        data = {"lists": [{"id": new_list_id(), "name": DEFAULT_LIST_NAME, "items": items}]}
        write_json(path, data)
        return data


def save_favs(user, data):
    write_json(os.path.join(user_dir(user), "favorites.json"), data)


def favorites_payload(data):
    return {"lists": data["lists"], "classOrder": CLASS_ORDER}


def list_name(v, lists, skip=None):
    name = clean_text(v, 40)
    if not name:
        raise ValueError("Name der Liste fehlt")
    if any(l["name"].lower() == name.lower() and l is not skip for l in lists):
        raise ValueError(f"Eine Liste „{name}“ gibt es schon")
    return name


def find_list(lists, lid):
    lst = next((l for l in lists if l["id"] == lid), None)
    if lst is None:
        raise ValueError("Liste nicht gefunden")
    return lst


def new_item(body, symbol):
    qt = clean_text(body.get("type"), 20).upper()
    cls, sub = classify(symbol, qt, None)
    return {
        "symbol": symbol,
        "name": clean_text(body.get("name")) or symbol,
        "type": qt,
        "exchange": clean_text(body.get("exchange"), 40),
        "cls": clean_text(body.get("cls"), 40) or cls,
        "sub": clean_text(body.get("sub"), 40) if "sub" in body else sub,
        "added": int(time.time()),
    }


def favorites_action(body, user):
    action = body.get("action")
    symbol = clean_text(body.get("symbol"), 30)
    with fav_lock:
        data = load_favs(user)
        lists = data["lists"]
        extra = {}

        # --- Listen selbst
        if action == "createList":
            if len(lists) >= LIST_MAX:
                raise ValueError(f"Höchstens {LIST_MAX} Listen")
            lst = {"id": new_list_id({l["id"] for l in lists}), "name": list_name(body.get("name"), lists), "items": []}
            lists.append(lst)
            extra["created"] = lst["id"]
        elif action == "renameList":
            lst = find_list(lists, body.get("list"))
            lst["name"] = list_name(body.get("name"), lists, skip=lst)
        elif action == "deleteList":
            lst = find_list(lists, body.get("list"))
            if len(lists) == 1:
                raise ValueError("Die letzte Liste kann man nicht löschen")
            lists.remove(lst)
        elif action == "moveList":
            lst = find_list(lists, body.get("list"))
            i = lists.index(lst)
            j = i + (-1 if body.get("dir") == "up" else 1)
            if 0 <= j < len(lists):
                lists[i], lists[j] = lists[j], lists[i]

        # --- Titel in einer Liste
        else:
            lst = find_list(lists, body.get("list"))
            items = lst["items"]
            idx = next((i for i, it in enumerate(items) if it["symbol"] == symbol), None)
            if action == "add":
                if not symbol:
                    raise ValueError("Symbol fehlt")
                if idx is None:
                    if len(items) >= LIST_ITEMS_MAX:
                        raise ValueError(f"Höchstens {LIST_ITEMS_MAX} Titel je Liste")
                    items.append(new_item(body, symbol))
            elif action == "remove":
                if idx is not None:
                    items.pop(idx)
            elif action in ("copyTo", "moveTo"):
                # In eine andere Liste übernehmen (Gruppe bleibt); steht der Titel dort schon, nur ggf. hier entfernen
                if idx is None:
                    raise ValueError("Titel nicht in der Liste")
                dest = find_list(lists, body.get("to"))
                if dest is lst:
                    raise ValueError("Das ist dieselbe Liste")
                if not any(it["symbol"] == symbol for it in dest["items"]):
                    if len(dest["items"]) >= LIST_ITEMS_MAX:
                        raise ValueError(f"Höchstens {LIST_ITEMS_MAX} Titel je Liste")
                    dest["items"].append({**items[idx], "added": int(time.time())})
                if action == "moveTo":
                    items.pop(idx)
            elif action == "regroup":
                if idx is None:
                    raise ValueError("Titel nicht in der Liste")
                items[idx]["cls"] = clean_text(body.get("cls"), 40) or items[idx]["cls"]
                items[idx]["sub"] = clean_text(body.get("sub"), 40)
            elif action == "move":
                # Innerhalb derselben Gruppe vor/hinter den Nachbarn schieben
                if idx is None:
                    raise ValueError("Titel nicht in der Liste")
                step = -1 if body.get("dir") == "up" else 1
                it = items[idx]
                same = [i for i, x in enumerate(items) if x["cls"] == it["cls"] and x.get("sub", "") == it.get("sub", "")]
                pos = same.index(idx)
                if 0 <= pos + step < len(same):
                    j = same[pos + step]
                    items[idx], items[j] = items[j], items[idx]
            elif action == "reorder":
                # Drag & Drop: vor/hinter einen anderen Titel setzen und dessen Gruppe übernehmen
                target = clean_text(body.get("target"), 30)
                if idx is None or target == symbol:
                    raise ValueError("Titel nicht in der Liste")
                item = items.pop(idx)
                t = next((i for i, it in enumerate(items) if it["symbol"] == target), None)
                if t is None:
                    items.insert(idx, item)
                    raise ValueError("Ziel nicht in der Liste")
                item["cls"], item["sub"] = items[t]["cls"], items[t].get("sub", "")
                items.insert(t + (1 if body.get("pos") == "after" else 0), item)
            elif action == "reset":
                lst["items"] = template_items()  # diese Liste durch die Startliste ersetzen
            else:
                raise ValueError("Unbekannte Aktion")
        save_favs(user, data)
        return {**favorites_payload(data), **extra}



# Einstellungen (Sprache, Design, Währung, Chart-Standard …) als Schlüssel → Text, so wie im localStorage des Browsers
PREF_KEY_RE = re.compile(r"^[A-Za-z]{1,30}$")
prefs_lock = threading.Lock()


def load_prefs(user):
    data = read_json(os.path.join(user_dir(user), "prefs.json"), {})
    return data if isinstance(data, dict) else {}


def clean_prefs(prefs):
    if not isinstance(prefs, dict) or len(prefs) > 50:
        raise ValueError("Ungültige Einstellungen")
    out = {}
    for k, v in prefs.items():
        if PREF_KEY_RE.match(str(k)) and isinstance(v, str) and len(v) <= 20000:
            out[k] = v
    return out


def save_prefs(user, prefs):
    clean = clean_prefs(prefs)
    with prefs_lock:
        write_json(os.path.join(user_dir(user), "prefs.json"), clean)
    return {"prefs": clean}


# ---------------------------------------------------------------- Positionen (Einstandskurs und Stückzahl je Titel)
# positions.json je Benutzer: {symbol: {qty, price, currency, updated}}. Kurs in Handelswährung des Titels oder in EUR
# (currency sagt, welche); Gewinn/Verlust rechnet die App (positions.js).

POS_MAX = 500
pos_lock = threading.Lock()


def load_positions(user):
    data = read_json(os.path.join(user_dir(user), "positions.json"), {})
    return data if isinstance(data, dict) else {}


def clean_position(v):
    try:
        qty, pr = float(v.get("qty")), float(v.get("price"))
    except (AttributeError, TypeError, ValueError):
        raise ValueError("Stückzahl und Einstandskurs angeben") from None
    if not (math.isfinite(qty) and math.isfinite(pr)) or qty <= 0 or pr <= 0 or qty > 1e12 or pr > 1e12:
        raise ValueError("Stückzahl und Einstandskurs müssen größer als 0 sein")
    upd = v.get("updated")
    return {"qty": qty, "price": pr, "currency": clean_text(v.get("currency"), 5).upper(),
            "updated": int(upd) if isinstance(upd, (int, float)) and upd > 0 else int(time.time())}


def positions_action(body, user):
    """{"symbol", "qty", "price", "currency"} speichert, {"symbol", "remove": true} entfernt die Position."""
    sym = clean_text(body.get("symbol"), 30)
    if not SYMBOL_RE.match(sym):
        raise ValueError("Ungültiges Symbol")
    with pos_lock:
        data = load_positions(user)
        if body.get("remove"):
            data.pop(sym, None)
        else:
            if sym not in data and len(data) >= POS_MAX:
                raise ValueError(f"Höchstens {POS_MAX} Positionen")
            data[sym] = clean_position({**body, "updated": None})
        write_json(os.path.join(user_dir(user), "positions.json"), data)
    return {"positions": data}
