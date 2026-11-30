"""Zeichnungen je Titel (Trendlinien, Fibonacci, …)."""

import math
import os
import re
import threading
import time

from .storage import clean_text, read_json, user_dir, write_json

DRAW_TYPES = {"trend": 2, "ray": 2, "hline": 1, "vline": 1, "rect": 2, "fib": 2, "measure": 2, "text": 1,
              "channel": 3, "position": 3}
DRAW_MAX = 300           # Zeichnungen je Titel
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
draw_lock = threading.Lock()


def load_drawings(user):
    data = read_json(os.path.join(user_dir(user), "drawings.json"), {})
    return data if isinstance(data, dict) else {}


def clean_drawing(d):
    """Eine Zeichnung prüfen; Punkte sind echte Unix-Zeit (t) und Kurs (p)."""
    if not isinstance(d, dict) or d.get("type") not in DRAW_TYPES:
        raise ValueError("Ungültige Zeichnung")
    pts = d.get("points")
    if not isinstance(pts, list) or len(pts) != DRAW_TYPES[d["type"]]:
        raise ValueError("Ungültige Punkte")
    points = []
    for p in pts:
        t, pr = float(p["t"]), float(p["p"])
        if not (-5e9 < t < 5e9) or math.isnan(pr) or abs(pr) > 1e15:
            raise ValueError("Ungültiger Punkt")
        points.append({"t": round(t, 1), "p": pr})
    out = {"id": clean_text(d.get("id"), 40) or str(time.time()), "type": d["type"], "points": points,
           "color": d.get("color") if COLOR_RE.match(str(d.get("color", ""))) else "#2962ff"}
    if d["type"] == "text":
        out["text"] = str(d.get("text") or "")[:300]
    return out


def save_drawings(user, symbol, drawings):
    if not isinstance(drawings, list) or len(drawings) > DRAW_MAX:
        raise ValueError("Zu viele Zeichnungen")
    clean = [clean_drawing(d) for d in drawings]
    with draw_lock:
        data = load_drawings(user)
        if clean:
            data[symbol] = clean
        else:
            data.pop(symbol, None)
        write_json(os.path.join(user_dir(user), "drawings.json"), data)
    from .alerts import (
        sync_line_alerts,  # erst hier: alerts importiert clean_drawing aus diesem Modul
    )
    sync_line_alerts(user, symbol, clean)
    return {"symbol": symbol, "drawings": clean}
