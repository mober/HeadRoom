"""API-Endpunkte als Tabelle: Pfad → Funktion(req). Die Funktionen kennen kein HTTP – sie bekommen eine Request mit
angemeldetem Benutzer, Abfrage-Parametern und JSON-Körper und geben ein dict zurück. Eingaben werden hier zentral
geprüft (Symbol, Symbol-Liste, Währung, Intervall); ungültige → ValueError (400), Admin-Route ohne Admin →
PermissionError (403), unbekannter Pfad → NotFound (404). Anmelden/Abmelden/me setzen Cookies und stehen in api.py.

Neuer Endpunkt: Funktion schreiben und in GET oder POST eintragen; nur für Admins: in ADMIN_ONLY.
"""

from .alerts import alerts_action, load_alerts
from .auth import change_password, me_payload, users_action, users_list
from .cryptodash import crypto_overview
from .drawings import load_drawings, save_drawings
from .fx import CCY_RE, chart_in, facts_in, live_in, quotes
from .market import INTERVALS, search
from .momentum import momentum
from .portfolio import portfolio
from .regime import regime
from .scan import scan
from .storage import SYMBOL_RE, clean_text
from .telegram import telegram_action, telegram_status
from .transfer import export_all, import_all
from .userdata import (
    favorites_action,
    favorites_payload,
    load_favs,
    load_positions,
    load_prefs,
    positions_action,
    save_prefs,
)
from .yahoo import guard

MAX_SYMBOLS = 100  # je Abfrage von Kursen, Ranking, Setups


class NotFound(Exception):
    pass


def valid_symbol(sym):
    sym = str(sym or "")
    if not SYMBOL_RE.match(sym):
        raise ValueError("Ungültiges Symbol")
    return sym


class Request:
    """Was ein Endpunkt braucht: user (angemeldet), query (dict wie parse_qs), body (JSON-dict bei POST), token."""

    def __init__(self, user, query=None, body=None, token=None):
        self.user, self.query, self.body, self.token = user, query or {}, body or {}, token

    def arg(self, key, default=""):
        return (self.query.get(key) or [default])[0]

    def symbol(self):
        return valid_symbol(self.arg("symbol"))

    def symbols(self):
        """symbols=A,B,C – ungültige fallen still weg, höchstens MAX_SYMBOLS."""
        return [s for s in self.arg("symbols").split(",") if SYMBOL_RE.match(s)][:MAX_SYMBOLS]

    def cur(self):
        """Anzeige-Währung (cur=EUR) oder "" für die Originalwährung."""
        cur = self.arg("cur").upper()
        return cur if CCY_RE.match(cur) else ""


# ---------------------------------------------------------------- GET

def get_search(req):
    q = clean_text(req.arg("q"), 60)
    return search(q) if q else {"query": "", "results": []}


def get_chart(req):
    sym, tf = req.arg("symbol"), req.arg("interval", "1d")
    if not SYMBOL_RE.match(sym) or tf not in INTERVALS:
        raise ValueError("Ungültiges Symbol oder Intervall")
    return chart_in(sym, tf, req.arg("ext") == "1", req.cur())


def get_drawings(req):
    sym = req.symbol()
    return {"symbol": sym, "drawings": load_drawings(req.user).get(sym, [])}


GET = {
    "/api/search": get_search,
    "/api/chart": get_chart,
    "/api/facts": lambda req: facts_in(req.symbol(), req.cur()),
    "/api/live": lambda req: live_in(req.symbol(), req.cur()),
    "/api/quotes": lambda req: quotes(req.symbols(), req.cur()),
    "/api/momentum": lambda req: momentum(req.symbols(), req.cur()),  # Ranking nach relativer Stärke
    "/api/scan": lambda req: scan(req.symbols()),  # Swing-Setups
    "/api/regime": lambda req: regime(),  # Marktampel
    "/api/crypto": lambda req: crypto_overview(),  # Daten aus dem Crypto-Dashboard
    "/api/status": lambda req: guard.status(),
    "/api/favorites": lambda req: favorites_payload(load_favs(req.user)),
    "/api/drawings": get_drawings,
    "/api/me/prefs": lambda req: {"prefs": load_prefs(req.user)},
    "/api/alerts": lambda req: {"alerts": load_alerts(req.user)},
    "/api/positions": lambda req: {"positions": load_positions(req.user)},
    "/api/portfolio": lambda req: portfolio(req.user),  # Depot-Übersicht in Euro
    "/api/telegram": lambda req: telegram_status(req.user),
    "/api/export": lambda req: export_all(req.user),
    "/api/users": lambda req: users_list(),
}

# ---------------------------------------------------------------- POST

POST = {
    "/api/me/password": lambda req: change_password(req.user, req.body.get("old"), req.body.get("new"), req.token),
    "/api/me/prefs": lambda req: save_prefs(req.user, req.body.get("prefs")),
    "/api/favorites": lambda req: favorites_action(req.body, req.user),
    "/api/drawings": lambda req: save_drawings(req.user, valid_symbol(req.body.get("symbol")), req.body.get("drawings")),
    "/api/alerts": lambda req: alerts_action(req.body, req.user),
    "/api/positions": lambda req: positions_action(req.body, req.user),
    "/api/telegram": lambda req: telegram_action(req.body, req.user),
    "/api/import": lambda req: import_all(req.body, req.user),
    "/api/users": lambda req: users_action(req.body, req.user),
}

ADMIN_ONLY = {"/api/users"}  # GET und POST
BODY_LIMIT = {"/api/import": 20_000_000}  # Bytes; sonst DEFAULT_BODY_LIMIT
DEFAULT_BODY_LIMIT = 500_000


def dispatch(method, path, req):
    """Endpunkt aufrufen; NotFound/PermissionError/ValueError übersetzt api.py in 404/403/400."""
    fn = (GET if method == "GET" else POST).get(path)
    if fn is None:
        raise NotFound(path)
    if path in ADMIN_ONLY and me_payload(req.user)["role"] != "admin":
        raise PermissionError("Nur für Admins")
    return fn(req)
