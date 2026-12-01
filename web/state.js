"use strict";
// Einstellungen, Zustand der App und feste Listen (Zeitrahmen, Indikatoren, Startliste).
// Einstellungen gelten je Gerät (Browser), Favoriten und Zeichnungen liegen dagegen auf dem Server.

const SETTINGS_DEFAULT = {
  cur: "",   // "" = Originalwährung, "EUR" = alles in Euro
  chart: { tf: "1d", ctype: "candles", inds: ["vol", "ma2", "ma3"], log: false, ext: false },  // Ansicht beim Öffnen
  mas: [{ n: 20, type: "sma" }, { n: 50, type: "sma" }, { n: 200, type: "sma" }],
  swing: { depot: 0, risk: 1 },  // Trade-Planer (swing.js): Depotwert in Euro, Risiko je Trade in %
};
function loadSettings() {
  const s = store.get("settings", null);
  if (s) {
    return {
      ...SETTINGS_DEFAULT, ...s,
      chart: { ...SETTINGS_DEFAULT.chart, ...(s.chart || {}) },
      swing: { ...SETTINGS_DEFAULT.swing, ...(s.swing || {}) },
      mas: Array.isArray(s.mas) && s.mas.length === 3 ? s.mas : SETTINGS_DEFAULT.mas,
    };
  }
  // Erster Start mit Einstellungen: bisher gemerkte Ansicht übernehmen
  const mig = { ma20: "ma1", ma50: "ma2", ma200: "ma3" };
  return {
    ...SETTINGS_DEFAULT,
    chart: {
      tf: store.get("tf", "1d"), ctype: store.get("ctype", "candles"),
      inds: store.get("inds", ["vol", "ma50", "ma200"]).map((k) => mig[k] || k),
      log: store.get("log", false), ext: store.get("ext", false),
    },
  };
}
const settings = loadSettings();
function saveSettings() { store.set("settings", settings); }
const curQ = () => (settings.cur ? "&cur=" + settings.cur : "");
const maLabel = (m) => (m.type === "ema" ? "EMA" : "MA") + m.n;

// ---------------------------------------------------------------- Zustand

// Währung ("" = Original, "EUR") → symbol → Kurs. Startet mit dem zuletzt gesehenen Stand dieses Geräts, damit die Liste
// beim Öffnen sofort Werte zeigt; die frischen Kurse kommen gleich danach (refreshQuotes, nach 5 s noch einmal).
const quoteCache = store.get("quoteSnap", {});
let quoteSaveTimer = null;
function saveQuoteSnap() {
  clearTimeout(quoteSaveTimer);
  quoteSaveTimer = setTimeout(() => {
    const snap = {};
    for (const [cur, qs] of Object.entries(quoteCache)) {
      snap[cur] = {};
      for (const [sym, q] of Object.entries(qs).slice(-300)) if (q && !q.error) snap[cur][sym] = { ...q, spark_t: undefined };
    }
    store.set("quoteSnap", snap);
  }, 2000);
}
// Zuletzt bekannter Faktor Handelswährung → Euro je Titel: {symbol: [fx, Handelswährung]}. Nur für die Vorschau beim
// Umschalten der Währung, bis die echten Kurse da sind (die rechnen jede Kerze mit ihrem eigenen Wechselkurs).
const fxHint = store.get("fxHint", {});
function learnFx(q) {
  if (!q || !q.symbol || q.currency !== "EUR" || q.price == null) return;
  const h = q.origCurrency ? [q.fx, q.origCurrency] : [1, "EUR"];
  if (!(h[0] > 0)) return;
  const old = fxHint[q.symbol];
  fxHint[q.symbol] = h;
  if (!old || old[1] !== h[1] || Math.abs(old[0] / h[0] - 1) > 0.002) saveFxHint();
}
let fxSaveTimer = null;
function saveFxHint() { clearTimeout(fxSaveTimer); fxSaveTimer = setTimeout(() => store.set("fxHint", fxHint), 1000); }

const state = {
  lists: [],           // alle Listen des Kontos: [{id, name, items}]
  listId: store.get("activeList", null), // aktive Liste – je Gerät, nicht mit dem Konto abgeglichen
  favs: [],            // Titel der aktiven Liste (= activeList().items)
  classOrder: [],
  // symbol → {price, changePct, spark, currency} der angezeigten Währung; je Währung ein eigener Zwischenspeicher
  // (quoteCache), damit das Umschalten sofort die zuletzt bekannten Kurse zeigt
  get quotes() { return (quoteCache[settings.cur] ||= {}); },
  set quotes(v) { quoteCache[settings.cur] = v; },
  current: null,       // {symbol, name, type, exchange, cls, sub}
  filter: store.get("filter", "Alle"),
  closed: new Set(store.get("closedGroups", [])),
  sort: store.get("listSort", "manual"),        // manual | name | chgDesc | chgAsc
  grouped: store.get("listGrouped", true),       // nach Assetklasse/Sektor gruppieren
  // Ansicht startet mit dem Standard aus den Einstellungen; Änderungen in der Leiste gelten bis zum Neuladen
  tf: settings.chart.tf,
  log: settings.chart.log,
  ctype: settings.chart.ctype,
  inds: new Set(settings.chart.inds),
  ext: settings.chart.ext,
  range: null,         // gewählter Zeitraum-Knopf (1D, 5D, …) oder null
};

const TFS = [["5m", L("5 Min", "5m")], ["15m", L("15 Min", "15m")], ["1h", L("1 Std", "1h")], ["4h", L("4 Std", "4h")], ["1d", L("1 T", "1D")], ["1wk", L("1 W", "1W")], ["1mo", L("1 M", "1M")]];
const CTYPES = [["candles", L("Kerzen", "Candles")], ["line", L("Linie", "Line")], ["area", L("Fläche", "Area")]];
const MA_KEYS = ["ma1", "ma2", "ma3"];
const MA_COLORS = { ma1: "#f5a623", ma2: "#2962ff", ma3: "#9c27b0" };
const indList = () => [["vol", L("Volumen", "Volume")], ...settings.mas.map((m, i) => [MA_KEYS[i], maLabel(m)]), ["bb", "BB"], ["rsi", "RSI"], ["macd", "MACD"]];
// Bollinger Bänder: gleitender Durchschnitt ± k Standardabweichungen (wie TradingView: SMA 20, 2σ, Populations-σ)
const BB_N = 20, BB_K = 2, BB_COLOR = "#00acc1";
const IND_TIPS = {
  vol: L("Handelsvolumen", "Trading volume"),
  bb: L("Bollinger Bänder 20/2 – Durchschnitt der letzten 20 Kerzen ± 2 Standardabweichungen. Enge Bänder = ruhiger Markt (oft vor einem Ausbruch), Kurs am oberen/unteren Band = gedehnt",
    "Bollinger Bands 20/2 – 20-candle average ± 2 standard deviations. Narrow bands = quiet market (often before a breakout), price at the upper/lower band = stretched"),
  rsi: L("RSI 14 – Relative Stärke (0–100): über 70 überkauft, unter 30 überverkauft. Eigenes Fenster unter dem Chart",
    "RSI 14 – Relative Strength (0–100): above 70 overbought, below 30 oversold. Separate pane below the chart"),
  macd: L("MACD 12/26/9 – Trendstärke und -wechsel: Kreuzt die MACD-Linie die Signallinie nach oben, gilt das als Kaufsignal. Eigenes Fenster",
    "MACD 12/26/9 – trend strength and reversals: the MACD line crossing above the signal line is read as a buy signal. Separate pane"),
};
const SUB_ORDER = {
  Indizes: ["USA", "Europa", "Asien", "Amerika (sonst.)", "Ozeanien"],
  Rohstoffe: ["Edelmetalle", "Energie", "Industriemetalle", "Agrar", "Sonstige"],
};

const STARTERS = [
  { symbol: "^GSPC", name: "S&P 500", type: "INDEX", cls: "Indizes", sub: "USA" },
  { symbol: "^GDAXI", name: "DAX", type: "INDEX", cls: "Indizes", sub: "Europa" },
  { symbol: "AAPL", name: "Apple Inc.", type: "EQUITY", cls: "Aktien", sub: "Technologie", exchange: "NASDAQ" },
  { symbol: "SAP.DE", name: "SAP SE", type: "EQUITY", cls: "Aktien", sub: "Technologie", exchange: "XETRA" },
  { symbol: "GC=F", name: "Gold", type: "FUTURE", cls: "Rohstoffe", sub: "Edelmetalle", exchange: "COMEX" },
  { symbol: "CL=F", name: L("Rohöl WTI", "Crude oil WTI"), type: "FUTURE", cls: "Rohstoffe", sub: "Energie", exchange: "NYMEX" },
  { symbol: "BTC-USD", name: "Bitcoin", type: "CRYPTOCURRENCY", cls: "Crypto", sub: "" },
  { symbol: "ETH-USD", name: "Ethereum", type: "CRYPTOCURRENCY", cls: "Crypto", sub: "" },
];

// Typ-Bezeichnung der Suchtreffer (Server liefert sie deutsch)
const TYPE_LABEL = { EQUITY: L("Aktie", "Stock"), ETF: "ETF", MUTUALFUND: L("Fonds", "Fund"), INDEX: "Index", FUTURE: "Future", CRYPTOCURRENCY: "Crypto", CURRENCY: L("Devisen", "Currency") };
const typeLabel = (type, fallback) => TYPE_LABEL[type] || fallback || type;

// Anzeige-Kürzel: Yahoo setzt vor Indizes ein "^" (^GSPC, ^NDX) – nur für die Abfrage nötig, nicht für die Anzeige
const dsym = (sym) => String(sym || "").replace(/^\^/, "");

const activeList = () => state.lists.find((l) => l.id === state.listId);
const listName = () => activeList()?.name || "Watchlist";
const isFav = (sym) => state.favs.some((f) => f.symbol === sym);
const favOf = (sym) => state.favs.find((f) => f.symbol === sym);
