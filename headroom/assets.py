"""Einordnung der Titel in Gruppen der Favoritenliste: Assetklasse (Aktien, Indizes, Rohstoffe …) und Untergruppe
(bei Aktien der Sektor auf Deutsch, bei Futures die Rohstoffart, bei Indizes die Region)."""

# Gruppen der Favoritenliste: Assetklasse → Untergruppe (bei Aktien der Sektor).
CLASS_ORDER = ["Indizes", "Aktien", "ETFs & Fonds", "Rohstoffe", "Crypto", "Devisen", "Anleihen", "Futures", "Sonstige"]

SECTOR_DE = {
    "Technology": "Technologie",
    "Healthcare": "Gesundheit",
    "Financial Services": "Finanzen",
    "Consumer Cyclical": "Zyklischer Konsum",
    "Consumer Defensive": "Basiskonsum",
    "Communication Services": "Kommunikation",
    "Industrials": "Industrie",
    "Energy": "Energie",
    "Basic Materials": "Grundstoffe",
    "Real Estate": "Immobilien",
    "Utilities": "Versorger",
}

# Futures nach Wurzelsymbol (vor "=F"): Rohstoffe in Untergruppen, dazu Index-, Crypto- und Zinsfutures.
FUTURE_GROUPS = {
    ("Rohstoffe", "Edelmetalle"): "GC MGC SI SIL PL PA",
    ("Rohstoffe", "Energie"): "CL QM MCL BZ NG QG RB HO",
    ("Rohstoffe", "Industriemetalle"): "HG MHG ALI",
    ("Rohstoffe", "Agrar"): "ZC ZW KE ZS ZM ZL ZO ZR KC SB CC CT OJ LBS LE HE GF DC",
    ("Indizes", ""): "ES MES NQ MNQ YM MYM RTY M2K NKD",
    ("Crypto", ""): "BTC MBT ETH MET BFF",
    ("Anleihen", ""): "ZB UB ZN TN ZF ZT",
}
FUTURE_ROOT = {root: grp for grp, roots in FUTURE_GROUPS.items() for root in roots.split()}

# Region bekannter Indizes (für die Untergruppe in der Favoritenliste)
INDEX_REGIONS = {
    "USA": "^GSPC ^SPX ^NDX ^IXIC ^DJI ^RUT ^VIX ^DJT ^SOX ^NYA",
    "Europa": "^GDAXI ^MDAXI ^SDAXI ^TECDAX ^STOXX50E ^STOXX ^FTSE ^FTMC ^FCHI ^AEX ^IBEX ^SSMI ^ATX ^BFX "
              "FTSEMIB.MI ^OMX ^OMXC25 ^OSEAX ^PSI20 WIG20.WA",
    "Asien": "^N225 ^HSI ^HSCE 000001.SS 000300.SS 399001.SZ ^BSESN ^NSEI ^KS11 ^TWII ^STI ^JKSE ^KLSE ^SET.BK",
    "Amerika (sonst.)": "^GSPTSE ^BVSP ^MXX ^MERV",
    "Ozeanien": "^AXJO ^AORD ^NZ50",
}
INDEX_REGION = {sym: reg for reg, syms in INDEX_REGIONS.items() for sym in syms.split()}

TYPE_DE = {
    "EQUITY": "Aktie",
    "ETF": "ETF",
    "MUTUALFUND": "Fonds",
    "INDEX": "Index",
    "FUTURE": "Future",
    "CRYPTOCURRENCY": "Crypto",
    "CURRENCY": "Devisen",
}


def classify(symbol, quote_type, sector=None):
    """Assetklasse und Untergruppe für einen Titel."""
    qt = (quote_type or "").upper()
    if qt == "EQUITY":
        return "Aktien", SECTOR_DE.get(sector or "", sector or "Ohne Sektor")
    if qt in ("ETF", "MUTUALFUND"):
        return "ETFs & Fonds", ""
    if qt == "INDEX":
        return "Indizes", INDEX_REGION.get(symbol.upper(), "")
    if qt == "CRYPTOCURRENCY":
        return "Crypto", ""
    if qt == "CURRENCY":
        return "Devisen", ""
    if qt == "FUTURE":
        root = symbol.split("=")[0].upper()
        return FUTURE_ROOT.get(root, ("Futures", ""))  # z. B. Einzelaktien-Futures, unbekannte Kontrakte
    return "Sonstige", ""
