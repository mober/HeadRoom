"""Währungsumrechnung (jede Kerze zum Wechselkurs ihres Zeitpunkts) und die Kurse der Watchlist."""

import bisect
import re
import time
from concurrent.futures import ThreadPoolExecutor

from .cache import fresh_only, wants_fresh
from .market import chart, currency_of, fundamentals, live, quote, spark
from .yahoo import UpstreamError

# ---------------------------------------------------------------- Währungsumrechnung

# Kurse in Untereinheiten (Pence, Cent, Agorot) → Hauptwährung und Faktor
MINOR_CCY = {"GBp": ("GBP", 0.01), "GBX": ("GBP", 0.01), "ZAc": ("ZAR", 0.01), "ILA": ("ILS", 0.01)}
CCY_RE = re.compile(r"^[A-Z]{3}$")
# Volatilitäts- und Stimmungsindizes sind Punkte bzw. Prozent, keine Preise: ohne Währung, nie umgerechnet
# (Yahoo meldet USD – in Euro „umgerechnet“ wäre ein VIX von 21 plötzlich 19,4)
UNITLESS = frozenset("^VIX ^VIX9D ^VIX3M ^VIX6M ^VVIX ^VXN ^VXD ^RVX ^OVX ^GVZ ^EVZ ^MOVE ^SKEW ^V2TX".split())


def unitless(symbol, data):
    return {**data, "currency": ""} if symbol in UNITLESS and data.get("currency") else data


class FxSeries:
    """Wechselkurs-Verlauf (Schlusskurse) von src nach dst; rate(t) = letzter Kurs bis zum Zeitpunkt t."""

    def __init__(self, src, dst, tf):
        base, self.factor = MINOR_CCY.get(src, (src, 1.0))
        self.identity = base == dst
        if self.identity:
            self.times, self.rates = [], []
            return
        data = chart(f"{base}{dst}=X", "1h" if tf == "4h" else tf)  # Stundenkurse sind genauer
        self.times = [k[0] for k in data["candles"]]
        self.rates = [k[4] for k in data["candles"]]
        self.now = data.get("price") or (self.rates[-1] if self.rates else None)
        if not self.rates or not self.now:
            raise UpstreamError(f"Kein Wechselkurs {base}/{dst}")

    def rate(self, t):
        if self.identity:
            return self.factor
        i = bisect.bisect_right(self.times, t) - 1
        return self.rates[max(i, 0)] * self.factor  # vor Beginn der Kursreihe: erster bekannter Kurs

    def current(self):
        return self.factor if self.identity else self.now * self.factor


def chart_in(symbol, tf, ext, cur):
    """Wie chart(), aber Kurse in die Währung cur umgerechnet – jede Kerze mit dem Wechselkurs ihres Zeitpunkts."""
    data = unitless(symbol, chart(symbol, tf, ext))
    src = data.get("currency") or ""
    if not cur or not src or src == cur:
        return data
    try:
        fx = FxSeries(src, cur, tf)
    except UpstreamError as e:
        return {**data, "fxError": str(e)}
    # Aktueller Kurs und Tagesänderung immer mit Stunden-Wechselkursen (wie in der Liste); die letzte Kerze bekommt
    # denselben Kurs, damit Liste, Kopf, Legende und Chart in jedem Zeitrahmen übereinstimmen
    now, prev = current_rates(src, cur, data.get("time"), fx)
    rates = [fx.rate(k[0]) for k in data["candles"]]
    if rates:
        rates[-1] = now
    candles = [[k[0], k[1] * r, k[2] * r, k[3] * r, k[4] * r, *k[5:]] for k, r in zip(data["candles"], rates)]
    out = {**data, "candles": candles, "fx": rates, "currency": cur, "origCurrency": src, "fxNow": now}
    for key in ("price", "dayHigh", "dayLow", "high52", "low52"):
        if out.get(key) is not None:
            out[key] = out[key] * now
    if data.get("changePct") is not None and prev:  # Tagesänderung inkl. Wechselkursänderung
        out["changePct"] = ((1 + data["changePct"] / 100) * now / prev - 1) * 100
    return out


def facts_in(symbol, cur):
    """Kennzahlen unter dem Chart: Marktkapitalisierung, KGV, Dividendenrendite (12 Monate).

    Dividenden und Kurs stammen aus derselben Kursreihe (gleiche Einheit, auch bei Pence); die Marktkapitalisierung
    bringt ihre Währung mit und wird bei Bedarf in cur umgerechnet. Fehlt etwas, fehlt nur dieses Feld.
    """
    data = chart(symbol, "1d")
    out = {"symbol": symbol}
    price, now = data.get("price"), data.get("time") or time.time()
    if data.get("type") in ("EQUITY", "ETF", "MUTUALFUND") and price:
        paid = [a for t, a in data.get("dividends") or [] if t > now - 365 * 86400]
        out["divYield"] = sum(paid) / price * 100 if paid else 0.0
    if data.get("type") != "EQUITY":
        return out
    try:
        f = fundamentals(symbol)
    except UpstreamError:
        return out
    if f.get("pe") is not None and f["pe"] > 0:
        out["pe"] = f["pe"]
    mc, ccy = f.get("marketCap"), f.get("marketCapCurrency") or MINOR_CCY.get(data.get("currency"), (data.get("currency"),))[0]
    if mc:
        if cur and ccy and cur != ccy:
            try:
                mc, ccy = mc * FxSeries(ccy, cur, "1h").current(), cur
            except UpstreamError:
                pass
        out.update(marketCap=mc, marketCapCurrency=ccy, asOf=f.get("asOf"))
    return out


def current_rates(src, cur, t, fallback):
    """Wechselkurs zum Zeitpunkt t und 24 h davor, aus Stundenkursen (Rückfall: übergebene Reihe)."""
    try:
        fx = FxSeries(src, cur, "1h")
    except UpstreamError:
        fx = fallback
    if not t:
        return fx.current(), None
    return fx.rate(t), fx.rate(t - 86400)


def convert_quote(q, cur):
    src = q.get("currency") or ""
    if not cur or not src or src == cur:
        return q
    fx = FxSeries(src, cur, "1d")
    now, prev = current_rates(src, cur, q.get("rate_t") or q.get("time"), fx)
    spark = [c * fx.rate(t) for c, t in zip(q["spark"], q["spark_t"])]
    if spark:
        spark[-1] = q["spark"][-1] * now
    out = {**q, "currency": cur, "origCurrency": src, "fx": now,
           "price": q["price"] * now if q.get("price") is not None else None, "spark": spark}
    if q.get("changePct") is not None and prev:
        out["changePct"] = ((1 + q["changePct"] / 100) * now / prev - 1) * 100
    return out


pool = ThreadPoolExecutor(max_workers=8)


def is_future(symbol):
    return symbol.endswith("=F")


def quotes(symbols, cur=""):
    """Kurse der Favoritenliste: Sammelabfragen à 20 Titel (1 Anfrage statt 20).

    Futures einzeln und nur alle 2 Min.: Yahoo rechnet deren Tagesänderung gegen den Abrechnungskurs, die
    Sammelabfrage nur gegen den letzten Handelskurs – sonst wiche die Liste vom Kopf der Detailseite ab.
    """
    batch_syms = [s for s in symbols if not is_future(s)]
    got = {}
    for i in range(0, len(batch_syms), 20):
        try:
            got.update(spark(batch_syms[i:i + 20]))
        except UpstreamError:
            pass  # Rückfall unten: Einzelabfragen bzw. letzte bekannte Werte

    fresh = wants_fresh()  # gilt auch in den Threads des Pools (Preisalarme brauchen frische Kurse)

    def one(s):
        with fresh_only(fresh):
            return one_(s)

    def one_(s):
        try:
            q = got.get(s) or quote(s, ttl=120 if is_future(s) else 60)
        except UpstreamError as e:
            return {"symbol": s, "error": str(e)}
        if s in UNITLESS:
            return unitless(s, q)
        if not cur:
            return q
        try:
            if not q.get("currency"):
                q = {**q, "currency": currency_of(s)}
            return convert_quote(q, cur)
        except UpstreamError:
            return q  # ohne Wechselkurs lieber in Originalwährung als gar nicht

    return {"quotes": list(pool.map(one, symbols)), "fetched_at": time.time()}


def live_in(symbol, cur):
    d = unitless(symbol, live(symbol))
    src = d.get("currency") or ""
    if not cur or not src or src == cur:
        return d
    try:
        fx = FxSeries(src, cur, "1h")
    except UpstreamError as e:
        return {**d, "fxError": str(e)}
    now, prev = current_rates(src, cur, d.get("time"), fx)
    out = {**d, "currency": cur, "origCurrency": src}
    for key in ("price", "dayHigh", "dayLow"):
        if out.get(key) is not None:
            out[key] = out[key] * now
    if d.get("changePct") is not None and prev:
        out["changePct"] = ((1 + d["changePct"] / 100) * now / prev - 1) * 100
    return out
