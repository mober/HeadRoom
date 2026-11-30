"""Export und Import aller Daten eines Benutzers (Sicherung als JSON)."""

import os
import time

from .drawings import DRAW_MAX, DRAW_TYPES, clean_drawing, draw_lock, load_drawings
from .storage import SYMBOL_RE, clean_text, user_dir, write_json
from .userdata import (
    DEFAULT_LIST_NAME,
    LIST_ID_RE,
    LIST_ITEMS_MAX,
    LIST_MAX,
    POS_MAX,
    clean_position,
    clean_prefs,
    fav_lock,
    load_favs,
    load_positions,
    load_prefs,
    new_list_id,
    pos_lock,
    save_favs,
    save_prefs,
)

# ---------------------------------------------------------------- Export / Import (je Benutzer)

def export_all(user):
    # "app" bleibt "watchlist" (Format der Sicherung, nicht der Name der App); ab Version 4 mit mehreren Listen
    return {"app": "watchlist", "version": 4, "exported": int(time.time()), "user": user,
            "lists": load_favs(user)["lists"], "drawings": load_drawings(user), "prefs": load_prefs(user),
            "positions": load_positions(user)}


def clean_items(favs):
    items, seen = [], set()
    for it in favs[:LIST_ITEMS_MAX]:
        if not isinstance(it, dict):
            continue
        sym = clean_text(it.get("symbol"), 30)
        if not SYMBOL_RE.match(sym) or sym in seen:
            continue
        seen.add(sym)
        items.append({"symbol": sym, "name": clean_text(it.get("name")) or sym, "type": clean_text(it.get("type"), 20).upper(),
                      "exchange": clean_text(it.get("exchange"), 40), "cls": clean_text(it.get("cls"), 40) or "Sonstige",
                      "sub": clean_text(it.get("sub"), 40), "added": int(it.get("added") or time.time())})
    return items


def import_all(body, user):
    """Ersetzt Listen, Zeichnungen (und Einstellungen, falls enthalten) durch den Inhalt einer Exportdatei.
    Versteht Sicherungen mit mehreren Listen ("lists", ab Version 4) und ältere mit einer ("favorites")."""
    draws = body.get("drawings") or {}
    raw = body.get("lists")
    if raw is None and isinstance(body.get("favorites"), list):
        raw = [{"name": DEFAULT_LIST_NAME, "items": body["favorites"]}]
    if not isinstance(raw, list) or not raw or not isinstance(draws, dict):
        raise ValueError("Keine gültige Exportdatei")
    lists = []
    for l in raw[:LIST_MAX]:
        if not isinstance(l, dict) or not isinstance(l.get("items"), list):
            continue
        base = name = clean_text(l.get("name"), 40) or DEFAULT_LIST_NAME
        n = 2
        while any(x["name"].lower() == name.lower() for x in lists):  # doppelte Namen: "Depot (2)"
            name, n = f"{base[:34]} ({n})", n + 1
        lid = l.get("id") if LIST_ID_RE.match(str(l.get("id", ""))) and l.get("id") not in {x["id"] for x in lists} \
            else new_list_id({x["id"] for x in lists})
        lists.append({"id": lid, "name": name, "items": clean_items(l["items"])})
    if not lists:
        raise ValueError("Keine gültige Exportdatei")
    clean_draws = {}
    for sym, lst in list(draws.items())[:2000]:
        if SYMBOL_RE.match(str(sym)) and isinstance(lst, list) and lst:
            clean_draws[sym] = [clean_drawing(d) for d in lst[:DRAW_MAX] if isinstance(d, dict) and d.get("type") in DRAW_TYPES]
    prefs = clean_prefs(body["prefs"]) if isinstance(body.get("prefs"), dict) else None
    positions = None
    if isinstance(body.get("positions"), dict):  # ältere Sicherungen ohne Positionen lassen die vorhandenen stehen
        positions = {}
        for sym, v in list(body["positions"].items())[:POS_MAX]:
            if SYMBOL_RE.match(str(sym)) and isinstance(v, dict):
                try:
                    positions[sym] = clean_position(v)
                except ValueError:
                    pass
    with fav_lock:
        save_favs(user, {"lists": lists})
    with draw_lock:
        write_json(os.path.join(user_dir(user), "drawings.json"), clean_draws)
    if prefs is not None:
        save_prefs(user, prefs)
    if positions is not None:
        with pos_lock:
            write_json(os.path.join(user_dir(user), "positions.json"), positions)
    return {"lists": len(lists), "favorites": sum(len(l["items"]) for l in lists),
            "drawings": sum(len(v) for v in clean_draws.values()), "prefs": prefs is not None,
            "positions": len(positions or {})}
