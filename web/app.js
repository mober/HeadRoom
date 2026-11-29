"use strict";

// ---------------------------------------------------------------- Hilfen

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};

async function api(path, body) {
  const opts = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
  const r = await fetch(path, opts);
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (data && typeof data === "object" && !Array.isArray(data)) showCooldown(data.cooldownUntil);
  if (!r.ok) throw new Error(serverMsg((data && data.error) || `HTTP ${r.status}`));
  return data;
}

// Hinweis, solange der Server wegen Yahoo-Limit pausiert (Kurse sind dann die zuletzt bekannten)
let cooldownTimer;
function showCooldown(until) {
  const el = document.getElementById("cooldown");
  if (!el) return;
  clearTimeout(cooldownTimer);
  if (!until || until * 1000 <= Date.now()) { el.hidden = true; return; }
  const t = new Date(until * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  el.textContent = L(`⚠ Yahoo bremst gerade (zu viele Anfragen). Pause bis ${t} – angezeigt werden die zuletzt bekannten Kurse.`,
    `⚠ Yahoo is rate-limiting (too many requests). Paused until ${t} – showing the last known prices.`);
  el.hidden = false;
  cooldownTimer = setTimeout(() => (el.hidden = true), until * 1000 - Date.now() + 1000);
}

function decimals(v, type) {
  const a = Math.abs(v);
  if (type === "CURRENCY") return a >= 20 ? 2 : 4;
  if (a >= 1) return 2;
  if (a >= 0.01) return 4;
  return 6;
}
function num(v, d) {
  return v == null || !isFinite(v) ? "–" : v.toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d });
}
function price(v, type) { return v == null ? "–" : num(v, decimals(v, type)); }
function money(v, cur, type) {
  if (v == null) return "–";
  const d = decimals(v, type);
  if (cur && /^[A-Z]{3}$/.test(cur)) {
    try {
      return v.toLocaleString(LOCALE, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol", minimumFractionDigits: d, maximumFractionDigits: d });
    } catch (e) {}
  }
  return num(v, d) + (cur ? " " + cur : "");
}
function pct(v) {
  if (v == null || !isFinite(v)) return "–";
  return (v > 0 ? "+" : v < 0 ? "−" : "±") + num(Math.abs(v), 2) + L(" %", "%");
}
function tone(v) { return v > 0 ? "up" : v < 0 ? "down" : ""; }
function compact(v) {
  if (v == null || !v) return "–";
  return v.toLocaleString(LOCALE, { notation: "compact", maximumFractionDigits: 1 });
}

let toastTimer;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
const isMobile = () => matchMedia("(max-width: 760px)").matches;

// ---------------------------------------------------------------- Einstellungen
// Gelten je Gerät (Browser). Favoriten und Zeichnungen liegen dagegen auf dem Server.

const SETTINGS_DEFAULT = {
  cur: "",   // "" = Originalwährung, "EUR" = alles in Euro
  chart: { tf: "1d", ctype: "candles", inds: ["vol", "ma2", "ma3"], log: false, ext: false },  // Ansicht beim Öffnen
  mas: [{ n: 20, type: "sma" }, { n: 50, type: "sma" }, { n: 200, type: "sma" }],
};
function loadSettings() {
  const s = store.get("settings", null);
  if (s) {
    return {
      ...SETTINGS_DEFAULT, ...s,
      chart: { ...SETTINGS_DEFAULT.chart, ...(s.chart || {}) },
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

const state = {
  favs: [],
  classOrder: [],
  quotes: {},          // symbol → {price, changePct, spark, currency}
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

const TFS = [["5m", L("5 Min", "5m")], ["15m", L("15 Min", "15m")], ["1h", L("1 Std", "1h")], ["1d", L("1 T", "1D")], ["1wk", L("1 W", "1W")], ["1mo", L("1 M", "1M")]];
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

const isFav = (sym) => state.favs.some((f) => f.symbol === sym);
const favOf = (sym) => state.favs.find((f) => f.symbol === sym);

// ---------------------------------------------------------------- Favoriten
// Jeder Besucher hat seine eigene Liste im Browser (localStorage "favorites"). Beim ersten Besuch wird sie aus der
// Vorlage des Servers (GET api/favorites) kopiert. Der Server speichert nichts mehr – die Vorlage bleibt unverändert.

const CLASS_ORDER = ["Indizes", "Aktien", "ETFs & Fonds", "Rohstoffe", "Crypto", "Devisen", "Anleihen", "Futures", "Sonstige"];
const TYPE_CLASS = { EQUITY: ["Aktien", "Ohne Sektor"], ETF: ["ETFs & Fonds", ""], MUTUALFUND: ["ETFs & Fonds", ""], INDEX: ["Indizes", ""],
  CRYPTOCURRENCY: ["Crypto", ""], CURRENCY: ["Devisen", ""], FUTURE: ["Futures", ""] };
const clean = (v, n = 80) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function readLocalFavs() {
  try { const d = JSON.parse(localStorage.getItem("favorites")); return d && Array.isArray(d.items) ? d.items : null; } catch (e) { return null; }
}
function writeLocalFavs(items) {
  try { localStorage.setItem("favorites", JSON.stringify({ items })); }
  catch (e) { throw new Error(L("Der Browser lässt kein Speichern zu (privates Fenster?)", "This browser does not allow saving (private window?)")); }
}

// Dieselben Aktionen wie früher auf dem Server (favorites_action in server.py), jetzt im Browser
async function favApi(body) {
  const items = state.favs.map((f) => ({ ...f }));
  const sym = clean(body.symbol, 30);
  const idx = items.findIndex((it) => it.symbol === sym);
  const notIn = () => new Error(L("Titel nicht in der Liste", "Symbol not in watchlist"));
  switch (body.action) {
    case "add": {
      if (!sym) throw new Error(L("Symbol fehlt", "Symbol missing"));
      if (idx >= 0) break;
      const type = clean(body.type, 20).toUpperCase(), [dc, ds] = TYPE_CLASS[type] || ["Sonstige", ""];
      items.push({ symbol: sym, name: clean(body.name) || sym, type, exchange: clean(body.exchange, 40),
        cls: clean(body.cls, 40) || dc, sub: "sub" in body && body.cls ? clean(body.sub, 40) : ds, added: Math.floor(Date.now() / 1000) });
      break;
    }
    case "remove":
      if (idx >= 0) items.splice(idx, 1);
      break;
    case "regroup":
      if (idx < 0) throw notIn();
      items[idx].cls = clean(body.cls, 40) || items[idx].cls;
      items[idx].sub = clean(body.sub, 40);
      break;
    case "move": { // innerhalb derselben Gruppe vor/hinter den Nachbarn
      if (idx < 0) throw notIn();
      const it = items[idx], same = items.map((x, i) => i).filter((i) => items[i].cls === it.cls && (items[i].sub || "") === (it.sub || ""));
      const j = same[same.indexOf(idx) + (body.dir === "up" ? -1 : 1)];
      if (j != null) [items[idx], items[j]] = [items[j], items[idx]];
      break;
    }
    case "reorder": { // Drag & Drop: vor/hinter einen anderen Titel, dessen Gruppe übernehmen
      if (idx < 0 || body.target === sym) throw notIn();
      const [item] = items.splice(idx, 1);
      const t = items.findIndex((x) => x.symbol === body.target);
      if (t < 0) throw new Error(L("Ziel nicht in der Liste", "Target not in watchlist"));
      item.cls = items[t].cls; item.sub = items[t].sub || "";
      items.splice(t + (body.pos === "after" ? 1 : 0), 0, item);
      break;
    }
    default:
      throw new Error("Unknown action");
  }
  writeLocalFavs(items);
  return { items, classOrder: CLASS_ORDER };
}

async function loadFavs() {
  let items = readLocalFavs();
  if (!items) {
    // Erster Besuch: Vorlage vom Server übernehmen und ab jetzt lokal führen
    items = (await api("api/favorites")).items.map(({ symbol, name, type, exchange, cls, sub, added }) => ({ symbol, name, type, exchange, cls, sub, added }));
    try { writeLocalFavs(items); } catch (e) {}
  }
  setFavs({ items, classOrder: CLASS_ORDER });
}
async function resetFavsToTemplate() {
  try { localStorage.removeItem("favorites"); } catch (e) {}
  await loadFavs();
  state.quotes = {};
  refreshQuotes();
}
function setFavs(d) {
  state.favs = d.items;
  state.classOrder = d.classOrder;
  renderList();
  renderStarters();
  syncStars();
}

async function addFav(item) {
  try {
    setFavs(await favApi({ action: "add", ...item }));
    toast(L(`${item.name || item.symbol} gespeichert`, `${item.name || item.symbol} added`));
    refreshQuotes();
  } catch (e) { toast(L("Speichern fehlgeschlagen: ", "Could not save: ") + e.message); }
}
async function removeFav(sym) {
  const name = favOf(sym)?.name || sym;
  try {
    setFavs(await favApi({ action: "remove", symbol: sym }));
    toast(L(`${name} entfernt`, `${name} removed`));
  } catch (e) { toast(L("Entfernen fehlgeschlagen: ", "Could not remove: ") + e.message); }
}
function toggleFav(item) { return isFav(item.symbol) ? removeFav(item.symbol) : addFav(item); }

function classesInUse() {
  const used = [...new Set(state.favs.map((f) => f.cls))];
  const known = state.classOrder.filter((c) => used.includes(c));
  return known.concat(used.filter((c) => !state.classOrder.includes(c)).sort((a, b) => a.localeCompare(b, "de")));
}
function subsSorted(cls, subs) {
  const order = SUB_ORDER[cls] || [];
  return subs.sort((a, b) => {
    if (a === b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const ia = order.indexOf(a), ib = order.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    if (a === "Ohne Sektor" || a === "Sonstige") return 1;
    if (b === "Ohne Sektor" || b === "Sonstige") return -1;
    return a.localeCompare(b, "de");
  });
}

function renderTabs(classes) {
  const tabs = ["Alle", ...classes];
  if (!tabs.includes(state.filter)) state.filter = "Alle";
  $("tabs").innerHTML = classes.length > 1
    ? tabs.map((t) => `<button type="button" data-tab="${esc(t)}" aria-pressed="${t === state.filter}">${esc(t === "Alle" ? L("Alle", "All") : grp(t))}</button>`).join("")
    : "";
}

function sparkSvg(values, up) {
  if (!values || values.length < 2) return `<svg width="64" height="24"></svg>`;
  const w = 64, h = 24, p = 2;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${(p + (i / (values.length - 1)) * (w - 2 * p)).toFixed(1)},${(h - p - ((v - min) / span) * (h - 2 * p)).toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(${up ? "--up" : "--down"})" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

function rowHtml(f) {
  const q = state.quotes[f.symbol] || {};
  const sel = state.current && state.current.symbol === f.symbol ? " sel" : "";
  const sparkUp = q.spark && q.spark.length > 1 ? q.spark[q.spark.length - 1] >= q.spark[0] : true;
  return `<div class="row${sel}" data-sym="${esc(f.symbol)}" role="button" tabindex="0"${canDrag() ? ' draggable="true"' : ""}>
      <div style="min-width:0"><div class="sym">${esc(dsym(f.symbol))}</div><div class="nm">${esc(dname(f.name))}</div></div>
      <div title="${L("Verlauf 1 Monat", "1-month trend")}">${sparkSvg(q.spark, sparkUp)}</div>
      <div class="vals num"><div class="px">${q.error ? '<span class="muted">–</span>' : price(q.price, f.type)}</div>
        <div class="ch ${tone(q.changePct)}">${pct(q.changePct)}</div></div>
      <button class="more" type="button" data-more="${esc(f.symbol)}" aria-label="${L("Optionen für", "Options for")} ${esc(dsym(f.symbol))}">⋯</button>
    </div>`;
}

const SORTS = [["manual", L("Manuell (ziehen zum Sortieren)", "Manual (drag to reorder)"), L("Manuell", "Manual")], ["name", "Name A–Z", "Name"],
  ["chgDesc", L("Tagesänderung – Gewinner zuerst", "Daily change – gainers first"), L("Gewinner", "Gainers")],
  ["chgAsc", L("Tagesänderung – Verlierer zuerst", "Daily change – losers first"), L("Verlierer", "Losers")]];

function sortItems(items) {
  const chg = (f) => state.quotes[f.symbol]?.changePct;
  const byChg = (dir) => (a, b) => {
    const x = chg(a), y = chg(b);
    if (x == null) return y == null ? 0 : 1; // ohne Kurs ans Ende
    if (y == null) return -1;
    return dir * (y - x);
  };
  if (state.sort === "name") return [...items].sort((a, b) => (a.name || a.symbol).localeCompare(b.name || b.symbol, "de"));
  if (state.sort === "chgDesc") return [...items].sort(byChg(1));
  if (state.sort === "chgAsc") return [...items].sort(byChg(-1));
  return items;
}
const canDrag = () => state.sort === "manual" && state.grouped;

let listDirty = false, dragSym = null;
function renderList() {
  if (dragSym) { listDirty = true; return; } // nicht mitten im Ziehen neu aufbauen
  const classes = classesInUse();
  renderTabs(classes);
  $("count").textContent = state.favs.length ? `${state.favs.length} ${L("Titel", state.favs.length === 1 ? "symbol" : "symbols")}` : "";
  $("sortBtn").textContent = "⇅ " + SORTS.find(([k]) => k === state.sort)[2] + (state.grouped ? "" : L(" · ohne Gruppen", " · ungrouped"));
  if (!state.favs.length) {
    $("list").innerHTML = `<div style="padding:16px" class="muted">${L("Noch keine Favoriten. Such oben nach einem Titel und klick auf ☆ – oder starte mit:", "Your watchlist is empty. Search for a symbol above and click ☆ – or start with:")}</div>
      <div class="chips" id="starterSide" style="padding:0 16px"></div>`;
    renderStarters();
    return;
  }
  const show = state.filter === "Alle" ? classes : [state.filter];
  if (!state.grouped) {
    // Eine Liste über alle (gefilterten) Gruppen – z. B. „Wer läuft heute am besten?“
    $("list").innerHTML = sortItems(state.favs.filter((f) => show.includes(f.cls))).map(rowHtml).join("");
    return;
  }
  $("list").innerHTML = show.map((cls) => {
    const items = state.favs.filter((f) => f.cls === cls);
    const subs = subsSorted(cls, [...new Set(items.map((f) => f.sub || ""))]);
    const closed = state.closed.has(cls) ? " closed" : "";
    const body = subs.map((sub) => {
      const rows = sortItems(items.filter((f) => (f.sub || "") === sub)).map(rowHtml).join("");
      return (sub && subs.length >= 1 ? `<div class="sub-head">${esc(grp(sub))}</div>` : "") + rows;
    }).join("");
    return `<div class="grp${closed}" data-cls="${esc(cls)}">
        <button class="grp-head" type="button" data-grp="${esc(cls)}" aria-expanded="${!closed}">
          <span class="caret">▾</span>${esc(grp(cls))}<span class="n">${items.length}</span></button>
        <div class="grp-body">${body}</div></div>`;
  }).join("");
}

function renderStarters() {
  const html = STARTERS.map((s) => `<button type="button" data-start="${esc(s.symbol)}" class="${isFav(s.symbol) ? "on" : ""}">${isFav(s.symbol) ? "★" : "☆"} ${esc(s.name)}</button>`).join("");
  $("starter").innerHTML = html;
  const side = $("starterSide");
  if (side) side.innerHTML = html;
}

$("list").addEventListener("click", (e) => {
  const grp = e.target.closest("[data-grp]");
  if (grp) {
    const cls = grp.dataset.grp;
    state.closed.has(cls) ? state.closed.delete(cls) : state.closed.add(cls);
    store.set("closedGroups", [...state.closed]);
    grp.parentElement.classList.toggle("closed");
    grp.setAttribute("aria-expanded", !state.closed.has(cls));
    return;
  }
  const more = e.target.closest("[data-more]");
  if (more) { e.stopPropagation(); openRowMenu(more.dataset.more, more); return; }
  const row = e.target.closest(".row");
  if (row) openSymbol(favOf(row.dataset.sym));
});
$("list").addEventListener("keydown", (e) => {
  const row = e.target.closest(".row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openSymbol(favOf(row.dataset.sym)); }
});
$("tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (!b) return;
  state.filter = b.dataset.tab;
  store.set("filter", state.filter);
  renderList();
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-start]");
  if (!b) return;
  const s = STARTERS.find((x) => x.symbol === b.dataset.start);
  if (isFav(s.symbol)) openSymbol(favOf(s.symbol));
  else addFav(s).then(() => { if (!state.current) openSymbol(favOf(s.symbol)); });
});

// ---------- Sortieren

$("sortBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const m = $("menu");
  m.innerHTML = SORTS.map(([k, l]) => `<button type="button" role="menuitemradio" data-sort="${k}" aria-checked="${state.sort === k}">${l}</button>`).join("") +
    `<hr><button type="button" role="menuitemcheckbox" data-grouped aria-checked="${state.grouped}">${L("Nach Gruppen ordnen", "Group by category")}</button>`;
  m.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.sort) { state.sort = b.dataset.sort; store.set("listSort", state.sort); }
    if (b.hasAttribute("data-grouped")) { state.grouped = !state.grouped; store.set("listGrouped", state.grouped); }
    closeMenu();
    renderList();
  };
  placeMenu($("sortBtn"));
});

// ---------- Drag & Drop (nur bei manueller Sortierung mit Gruppen)

const clearDrop = () => document.querySelectorAll("#list .drop-before, #list .drop-after").forEach((r) => r.classList.remove("drop-before", "drop-after"));
$("list").addEventListener("dragstart", (e) => {
  const row = e.target.closest(".row[draggable]");
  if (!row) return;
  dragSym = row.dataset.sym;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragSym);
  row.classList.add("dragging");
});
$("list").addEventListener("dragover", (e) => {
  const row = e.target.closest(".row");
  if (!dragSym || !row || row.dataset.sym === dragSym) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
  clearDrop();
  row.classList.add(after ? "drop-after" : "drop-before");
});
$("list").addEventListener("drop", async (e) => {
  const row = e.target.closest(".row");
  if (!dragSym || !row || row.dataset.sym === dragSym) return;
  e.preventDefault();
  const pos = row.classList.contains("drop-after") ? "after" : "before";
  const sym = dragSym, target = row.dataset.sym;
  const from = favOf(sym), to = favOf(target);
  clearDrop();
  try {
    setFavs(await favApi({ action: "reorder", symbol: sym, target, pos }));
    if (from && to && (from.cls !== to.cls || (from.sub || "") !== (to.sub || ""))) toast(`${from.name} → ${grp(to.cls)}${to.sub ? " · " + grp(to.sub) : ""}`);
  } catch (err) { toast(err.message); }
});
$("list").addEventListener("dragend", () => {
  dragSym = null;
  clearDrop();
  document.querySelectorAll("#list .dragging").forEach((r) => r.classList.remove("dragging"));
  if (listDirty) { listDirty = false; renderList(); }
});

// ---------- Menü je Zeile

function closeMenu() { $("menu").hidden = true; }
function placeMenu(anchor) {
  const m = $("menu");
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8)) + "px";
  m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + "px";
}

function openRowMenu(sym, anchor) {
  const m = $("menu");
  m.innerHTML = `<button type="button" data-act="up">↑ ${L("Nach oben", "Move up")}</button>
    <button type="button" data-act="down">↓ ${L("Nach unten", "Move down")}</button>
    <button type="button" data-act="regroup">${L("Gruppe ändern …", "Change group …")}</button>
    <hr><button type="button" data-act="remove" class="danger">${L("Aus Favoriten entfernen", "Remove from watchlist")}</button>`;
  m.onclick = async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "regroup") return openRegroup(sym, anchor);
    closeMenu();
    if (act === "remove") return removeFav(sym);
    try { setFavs(await favApi({ action: "move", symbol: sym, dir: act })); }
    catch (err) { toast(err.message); }
  };
  placeMenu(anchor);
}

function openRegroup(sym, anchor) {
  const f = favOf(sym);
  const classes = [...new Set([...state.classOrder, ...state.favs.map((x) => x.cls)])];
  const subs = [...new Set(state.favs.map((x) => x.sub).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const m = $("menu");
  m.innerHTML = `<form id="regroup">
      <strong>${esc(dsym(f.symbol))}</strong>
      <label>${L("Assetklasse", "Asset class")}
        <input name="cls" list="clsList" value="${esc(f.cls)}" required maxlength="40"></label>
      <label>${L("Untergruppe / Sektor (leer = keine)", "Subgroup / sector (empty = none)")}
        <input name="sub" list="subList" value="${esc(f.sub || "")}" maxlength="40"></label>
      <datalist id="clsList">${classes.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <datalist id="subList">${subs.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <button class="ok" type="submit">${L("Übernehmen", "Apply")}</button>
    </form>`;
  m.onclick = null;
  $("regroup").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeMenu();
    try { setFavs(await favApi({ action: "regroup", symbol: sym, cls: fd.get("cls"), sub: fd.get("sub") })); }
    catch (err) { toast(err.message); }
  };
  placeMenu(anchor);
  m.querySelector("input").focus();
}
document.addEventListener("mousedown", (e) => { if (!$("menu").hidden && !e.target.closest("#menu")) closeMenu(); });

// ---------------------------------------------------------------- Kurse

let quoteBusy = false;
async function refreshQuotes() {
  const syms = state.favs.map((f) => f.symbol);
  if (!syms.length || quoteBusy) return;
  quoteBusy = true;
  try {
    const d = await api("api/quotes?symbols=" + encodeURIComponent(syms.join(",")) + curQ());
    for (const q of d.quotes) state.quotes[q.symbol] = q;
    renderList();
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
  finally { quoteBusy = false; }
}

// ---------------------------------------------------------------- Suche

const qEl = $("q"), resEl = $("results");
let searchTimer, searchSeq = 0, results = [], active = -1;

qEl.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = qEl.value.trim();
  if (!q) { hideResults(); return; }
  searchTimer = setTimeout(() => runSearch(q), 220);
});
qEl.addEventListener("focus", () => { if (qEl.value.trim() && results.length) resEl.hidden = false; });
qEl.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!results.length) return;
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
    renderResults();
    resEl.querySelector(".res.active")?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    const r = results[active >= 0 ? active : 0];
    if (r) pickResult(r);
  } else if (e.key === "Escape") {
    hideResults();
    qEl.blur();
  }
});
document.addEventListener("mousedown", (e) => { if (!e.target.closest("#search")) hideResults(); });

async function runSearch(q) {
  const seq = ++searchSeq;
  resEl.hidden = false;
  if (!results.length) resEl.innerHTML = `<div class="res-empty">${L("Suche …", "Searching …")}</div>`;
  try {
    const d = await api("api/search?q=" + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    results = d.results;
    active = results.length ? 0 : -1;
    renderResults(q);
  } catch (e) {
    if (seq !== searchSeq) return;
    results = [];
    resEl.innerHTML = `<div class="res-empty">${L("Suche fehlgeschlagen", "Search failed")}: ${esc(e.message)}</div>`;
  }
}

function renderResults(q) {
  if (!results.length) {
    resEl.innerHTML = `<div class="res-empty">${L(`Nichts gefunden für „${esc(q ?? qEl.value)}“. Tipp: Symbol (z. B. NVDA, SIE.DE, SI=F) oder englischen Namen probieren.`, `No results for “${esc(q ?? qEl.value)}”. Tip: try the ticker (e.g. NVDA, SIE.DE, SI=F).`)}</div>`;
    return;
  }
  resEl.innerHTML = results.map((r, i) => {
    const fav = isFav(r.symbol);
    const group = grp(r.cls) + (r.sub ? " · " + grp(r.sub) : "");
    const add = L("Zu Favoriten", "Add to watchlist"), rem = L("Aus Favoriten entfernen", "Remove from watchlist");
    return `<div class="res${i === active ? " active" : ""}" data-i="${i}" role="option" aria-selected="${i === active}">
        <button class="star${fav ? " on" : ""}" type="button" data-fav="${i}" aria-label="${fav ? rem : add}" title="${fav ? rem : add + " (" + esc(group) + ")"}">${fav ? "★" : "☆"}</button>
        <span class="sym">${esc(dsym(r.symbol))}</span>
        <span class="nm">${esc(r.name)}</span>
        <span class="where"><span class="badge">${esc(typeLabel(r.type, r.typeLabel))}</span> <span class="muted small">${esc(r.exchange)}</span></span>
      </div>`;
  }).join("");
}

resEl.addEventListener("mousedown", (e) => e.preventDefault()); // Fokus im Suchfeld behalten
resEl.addEventListener("click", async (e) => {
  const star = e.target.closest("[data-fav]");
  if (star) {
    await toggleFav(results[+star.dataset.fav]);
    renderResults();
    return;
  }
  const row = e.target.closest(".res[data-i]");
  if (row) pickResult(results[+row.dataset.i]);
});

function pickResult(r) {
  hideResults();
  qEl.value = "";
  qEl.blur();
  results = [];
  openSymbol(favOf(r.symbol) || r);
}
function hideResults() { resEl.hidden = true; }

document.addEventListener("keydown", (e) => {
  const typing = e.target.closest("input, textarea, select");
  if (e.key === "/" && !typing) { e.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (e.key === "Escape") closeMenu();
  // Pfeiltasten wandern durch die Favoriten (wie bei TradingView)
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !typing && !e.target.closest(".results")) {
    const rows = [...document.querySelectorAll("#list .grp:not(.closed) .row")];
    if (!rows.length) return;
    e.preventDefault();
    let i = rows.findIndex((r) => r.classList.contains("sel"));
    i = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
    openSymbol(favOf(rows[i].dataset.sym));
    rows[i].scrollIntoView({ block: "nearest" });
  }
});

// ---------------------------------------------------------------- Chart

let chart, mainSeries, volSeries;
const maSeries = {};
let chartData = null;   // letzte Antwort von /api/chart
let loadSeq = 0;
let lastCandles = [];   // umgerechnete Kerzen für Legende und Updates

function chartColors() {
  return {
    text: cssVar("--muted"), grid: cssVar("--grid"), line: cssVar("--line"),
    up: cssVar("--up"), down: cssVar("--down"), accent: cssVar("--accent"), panel: cssVar("--panel"),
  };
}

function initChart() {
  const c = chartColors();
  chart = LightweightCharts.createChart($("chart"), {
    autoSize: true,
    layout: { background: { type: "solid", color: "transparent" }, textColor: c.text, fontSize: 11 },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line, scaleMargins: { top: 0.12, bottom: 0.08 }, mode: state.log ? 1 : 0 },
    timeScale: { borderColor: c.line, rightOffset: 6, timeVisible: true, secondsVisible: false },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    // Bedienung wie TradingView: Mausrad zoomt, Ziehen verschiebt, Ziehen an den Achsen staucht/streckt,
    // Doppelklick auf eine Achse setzt sie zurück. Senkrechtes Wischen auf dem Handy scrollt die Seite.
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    kineticScroll: { mouse: false, touch: true },
    localization: {
      locale: LOCALE,
      priceFormatter: (p) => price(p, state.current?.type),
    },
  });
  chart.subscribeCrosshairMove(updateLegend);
  chart.timeScale().subscribeVisibleLogicalRangeChange(updateToNow);
  // Ziehen an der Preisachse schaltet die Auto-Skalierung ab – Knopf "Auto" nachziehen
  $("chart").addEventListener("mouseup", () => setTimeout(syncTools, 0));
  $("chart").addEventListener("touchend", () => setTimeout(syncTools, 0));
  syncTools();
}

function syncTools() {
  if (!chart) return;
  const ps = chart.priceScale("right").options();
  $("tAuto").setAttribute("aria-pressed", ps.autoScale);
  $("tLog").setAttribute("aria-pressed", ps.mode === LightweightCharts.PriceScaleMode.Logarithmic);
  $("tFull").setAttribute("aria-pressed", !!document.fullscreenElement);
}
function updateToNow() {
  if (!chart || !lastCandles.length) { $("toNow").hidden = true; return; }
  const r = chart.timeScale().getVisibleLogicalRange();
  $("toNow").hidden = !r || r.to >= lastCandles.length - 1;
}
function resetView() {
  chart.priceScale("right").applyOptions({ autoScale: true });
  defaultRange();
  syncTools();
}
function toggleLog() {
  const log = chart.priceScale("right").options().mode === LightweightCharts.PriceScaleMode.Logarithmic;
  state.log = !log;
  chart.priceScale("right").applyOptions({ mode: state.log ? LightweightCharts.PriceScaleMode.Logarithmic : LightweightCharts.PriceScaleMode.Normal, autoScale: true });
  syncTools();
}
function toggleFull() {
  const wrap = document.querySelector(".chart-wrap");
  if (document.fullscreenElement) document.exitFullscreen();
  else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => toast(L("Vollbild nicht möglich", "Full screen not available")));
  else toast(L("Vollbild wird hier nicht unterstützt", "Full screen is not supported here"));
}
$("tAuto").addEventListener("click", () => { chart.priceScale("right").applyOptions({ autoScale: true }); syncTools(); });
$("tLog").addEventListener("click", toggleLog);
$("tReset").addEventListener("click", resetView);
$("tFull").addEventListener("click", toggleFull);
$("toNow").addEventListener("click", () => chart.timeScale().scrollToRealTime());
document.addEventListener("fullscreenchange", syncTools);
document.addEventListener("keydown", (e) => {
  if (!chart || $("view").hidden || e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (e.altKey && (k === "r" || e.code === "KeyR")) { e.preventDefault(); resetView(); }
  else if (e.altKey) return;
  else if (k === "l") toggleLog();
  else if (k === "a") { chart.priceScale("right").applyOptions({ autoScale: true }); syncTools(); }
  else if (k === "f") toggleFull();
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    // Chart Kerze für Kerze verschieben (wie TradingView)
    e.preventDefault();
    const r = chart.timeScale().getVisibleLogicalRange();
    const step = (e.key === "ArrowLeft" ? -1 : 1) * Math.max(1, Math.round((r.to - r.from) / 20));
    chart.timeScale().setVisibleLogicalRange({ from: r.from + step, to: r.to + step });
  }
});

function applyTheme() {
  applyScheme(); // Farbschema hat je Hell/Dunkel eigene Töne (schemes.js)
  if (!chart) return;
  const c = chartColors();
  chart.applyOptions({
    layout: { textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line },
    timeScale: { borderColor: c.line },
  });
  if (chartData) buildSeries();
}

// Yahoo liefert Unix-Zeit; das Chart zeigt sie als UTC. Intraday → Ortszeit des Browsers,
// Tageskerzen → Kalendertag an der Börse (sonst rutscht z. B. Tokio einen Tag zurück).
function toChartTime(t, intraday, gmt) {
  if (intraday) return t - new Date(t * 1000).getTimezoneOffset() * 60;
  return Math.floor((t + gmt) / 86400) * 86400;
}

function convert(d) {
  const out = [];
  d.candles.forEach(([t, o, h, l, c, v, ext], i) => {
    const fx = d.fx ? d.fx[i] : 1; // Wechselkurs der Kerze (für Zeichnungen in Originalwährung)
    const time = toChartTime(t, d.intraday, d.gmtoffset);
    const prev = out[out.length - 1];
    if (prev && time <= prev.time) {
      out[out.length - 1] = { ...prev, high: Math.max(prev.high, h), low: Math.min(prev.low, l), close: c, volume: (prev.volume || 0) + v, fx };
      return;
    }
    out.push({ time, open: o, high: h, low: l, close: c, volume: v, out: ext === 1, fx });
  });
  return out;
}

function hexFade(col) { return /^#[0-9a-f]{6}$/i.test(col) ? col + "55" : col; }

// Einfacher (SMA) oder exponentieller (EMA) Durchschnitt; erster Wert bei Kerze n-1, EMA startet mit dem SMA
function movingAvg(candles, n, type) {
  const out = [];
  let sum = 0, ema = null;
  const k = 2 / (n + 1);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i].close;
    if (type === "ema") {
      if (i < n) { sum += c; if (i === n - 1) ema = sum / n; } else ema = c * k + ema * (1 - k);
      if (i >= n - 1) out.push({ time: candles[i].time, value: ema });
    } else {
      sum += c;
      if (i >= n) sum -= candles[i - n].close;
      if (i >= n - 1) out.push({ time: candles[i].time, value: sum / n });
    }
  }
  return out;
}
const maData = {};

function removeSeries() {
  for (const s of [mainSeries, volSeries, ...Object.values(maSeries), ...bbSeries]) if (s) chart.removeSeries(s);
  mainSeries = volSeries = null;
  for (const k of Object.keys(maSeries)) delete maSeries[k];
  bbSeries = [];
}

let bbSeries = [], bbData = null;
function bollinger(candles, n = BB_N, k = BB_K) {
  const upper = [], mid = [], lower = [];
  let sum = 0, sumSq = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i].close;
    sum += c; sumSq += c * c;
    if (i >= n) { const o = candles[i - n].close; sum -= o; sumSq -= o * o; }
    if (i >= n - 1) {
      const m = sum / n, sd = Math.sqrt(Math.max(0, sumSq / n - m * m)), t = candles[i].time;
      upper.push({ time: t, value: m + k * sd }); mid.push({ time: t, value: m }); lower.push({ time: t, value: m - k * sd });
    }
  }
  return { upper, mid, lower };
}

function buildSeries() {
  removeSeries();
  const c = chartColors();
  const candles = lastCandles;
  const last = candles[candles.length - 1];
  const d = last ? decimals(last.close, state.current?.type) : 2;
  const pf = { type: "price", precision: d, minMove: Math.pow(10, -d) };
  const up = candles.length > 1 && last.close >= candles[0].close;

  if (state.ctype === "candles") {
    mainSeries = chart.addCandlestickSeries({
      upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down,
      wickUpColor: c.up, wickDownColor: c.down, priceFormat: pf,
    });
    // Vor-/nachbörsliche Kerzen blass, wie bei TradingView
    mainSeries.setData(candles.map(({ time, open, high, low, close, out }) => {
      if (!out) return { time, open, high, low, close };
      const col = hexFade(close >= open ? c.up : c.down);
      return { time, open, high, low, close, color: col, borderColor: col, wickColor: col };
    }));
  } else {
    const color = state.ctype === "area" ? (up ? c.up : c.down) : c.accent;
    mainSeries = state.ctype === "area"
      ? chart.addAreaSeries({ lineColor: color, topColor: color + "55", bottomColor: color + "05", lineWidth: 2, priceFormat: pf })
      : chart.addLineSeries({ color, lineWidth: 2, priceFormat: pf });
    mainSeries.setData(candles.map(({ time, close }) => ({ time, value: close })));
  }

  if (state.inds.has("vol") && candles.some((x) => x.volume)) {
    volSeries = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volSeries.setData(candles.map((x) => ({ time: x.time, value: x.volume, color: (x.close >= x.open ? c.up : c.down) + "66" })));
  }
  MA_KEYS.forEach((key, i) => {
    delete maData[key];
    if (!state.inds.has(key)) return;
    const { n, type } = settings.mas[i];
    if (candles.length < n) return;
    // autoscaleInfoProvider → null: die Preisachse richtet sich nur nach den Kerzen, eine weit entfernte
    // Durchschnittslinie läuft dann aus dem Bild statt die Kerzen zusammenzustauchen
    maSeries[key] = chart.addLineSeries({ color: MA_COLORS[key], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
    maData[key] = movingAvg(candles, n, type);
    maSeries[key].setData(maData[key]);
  });
  bbData = null;
  if (state.inds.has("bb") && candles.length >= BB_N) {
    bbData = bollinger(candles);
    const opt = { color: BB_COLOR, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const up = chart.addLineSeries(opt), mid = chart.addLineSeries({ ...opt, color: BB_COLOR + "99", lineStyle: 2 }), lo = chart.addLineSeries(opt);
    up.setData(bbData.upper); mid.setData(bbData.mid); lo.setData(bbData.lower);
    bbSeries = [up, mid, lo];
  }
  if (typeof buildOsc === "function") buildOsc(); // RSI/MACD-Fenster (osc.js)
  updateLegend();
}

// Zeitraum-Knöpfe unter dem Chart (wie TradingView): wählen eine passende Kerzengröße und den Ausschnitt
const RANGES = [
  ["1D", L("1T", "1D"), "5m", L("Letzter Handelstag in 5-Minuten-Kerzen", "Last trading day, 5-minute candles")],
  ["5D", L("5T", "5D"), "15m", L("Letzte 5 Handelstage in 15-Minuten-Kerzen", "Last 5 trading days, 15-minute candles")],
  ["1M", "1M", "1h", L("Letzter Monat in Stundenkerzen", "Last month, hourly candles")],
  ["6M", "6M", "1d", L("Letzte 6 Monate in Tageskerzen", "Last 6 months, daily candles")],
  ["YTD", "YTD", "1d", L("Seit Jahresbeginn in Tageskerzen", "Year to date, daily candles")],
  ["1Y", L("1J", "1Y"), "1d", L("Letztes Jahr in Tageskerzen", "Last year, daily candles")],
  ["5Y", L("5J", "5Y"), "1wk", L("Letzte 5 Jahre in Wochenkerzen", "Last 5 years, weekly candles")],
  ["MAX", L("Max", "All"), "1mo", L("Gesamte Historie in Monatskerzen", "Full history, monthly candles")],
];

function renderRanges() {
  $("ranges").innerHTML = RANGES.map(([k, l, , tip]) =>
    `<button type="button" data-range="${k}" aria-pressed="${state.range === k}" title="${tip}">${l}</button>`).join("");
}

function applyRange(key) {
  const n = lastCandles.length;
  if (!n) return;
  const ts = chart.timeScale();
  if (key === "MAX") { ts.fitContent(); return; }
  const lastT = lastCandles[n - 1].time;
  let from;
  if (key === "1D" || key === "5D") {
    // Handelstage rückwärts zählen (Kalendertag in Ortszeit, Wochenenden/Feiertage zählen nicht)
    const want = key === "1D" ? 1 : 5, day = (t) => Math.floor(t / 86400);
    let i = n - 1, cur = day(lastT), days = 0;
    for (; i >= 0; i--) {
      const d = day(lastCandles[i].time);
      if (d !== cur) { days++; cur = d; if (days >= want) break; }
    }
    from = i + 1;
  } else {
    const d = new Date(lastT * 1000);
    if (key === "YTD") d.setUTCMonth(0, 1), d.setUTCHours(0, 0, 0, 0);
    else d.setUTCMonth(d.getUTCMonth() - { "1M": 1, "6M": 6, "1Y": 12, "5Y": 60 }[key]);
    from = lastCandles.findIndex((c) => c.time >= d.getTime() / 1000);
    if (from < 0) from = 0;
  }
  ts.setVisibleLogicalRange({ from: from - 0.5, to: n - 1 + 3 });
}

$("ranges").addEventListener("click", (e) => {
  const b = e.target.closest("[data-range]");
  if (!b || !chart) return;
  const [key, , tf] = RANGES.find(([k]) => k === b.dataset.range);
  state.range = key;
  chart.priceScale("right").applyOptions({ autoScale: true });
  renderRanges();
  if (tf !== state.tf) { state.tf = tf; renderToolbar(); loadChart(); } // Ausschnitt setzt loadChart
  else { applyRange(key); syncTools(); }
});

function defaultRange() {
  // Startausschnitt je Zeitrahmen, damit "max" nicht 40 Jahre zusammenquetscht
  const bars = { "5m": 160, "15m": 160, "1h": 200, "1d": 260, "1wk": 260, "1mo": 240 }[state.tf] || 200;
  const n = lastCandles.length;
  if (n > bars) chart.timeScale().setVisibleLogicalRange({ from: n - bars, to: n + 4 });
  else chart.timeScale().fitContent();
}

function showChartMsg(msg) {
  const el = $("chartMsg");
  el.hidden = !msg;
  el.textContent = msg || "";
}

async function loadChart(keepRange) {
  const sym = state.current.symbol, tf = state.tf;
  const seq = ++loadSeq;
  if (!keepRange) showChartMsg(L("Lade Chart …", "Loading chart …"));
  try {
    const d = await api(`api/chart?symbol=${encodeURIComponent(sym)}&interval=${tf}${state.ext ? "&ext=1" : ""}${curQ()}`);
    if (seq !== loadSeq) return;
    if (!d.candles.length) { showChartMsg(L("Für diesen Zeitrahmen gibt es keine Kurse.", "No prices for this timeframe.")); return; }
    showChartMsg("");
    const prevLen = lastCandles.length;
    const range = keepRange ? chart.timeScale().getVisibleLogicalRange() : null;
    chartData = d;
    lastCandles = convert(d);
    if (!state.current.name || state.current.name === sym) state.current.name = d.name;
    buildSeries();
    if (range) {
      const shift = lastCandles.length - prevLen; // neue Kerzen rechts → Ausschnitt mitschieben
      chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    } else {
      chart.priceScale("right").applyOptions({ autoScale: true });
      state.range ? applyRange(state.range) : defaultRange();
    }
    updateToNow();
    syncTools();
    renderToolbar(); // MA-Knöpfe je nach Zahl der Kerzen freigeben
    renderHead();
  } catch (e) {
    if (seq !== loadSeq) return;
    if (!keepRange) showChartMsg(L("Chart konnte nicht geladen werden: ", "Could not load chart: ") + e.message);
  }
}

function updateLegend(param) {
  const el = $("legend");
  if (!lastCandles.length) { el.innerHTML = ""; return; }
  let idx = lastCandles.length - 1;
  if (param && param.time != null) {
    const i = lastCandles.findIndex((x) => x.time === param.time);
    if (i >= 0) idx = i;
  }
  const k = lastCandles[idx], prev = lastCandles[idx - 1];
  const ch = prev ? (k.close / prev.close - 1) * 100 : null;
  const t = state.current?.type;
  const mas = Object.keys(maSeries).map((key) => {
    const m = settings.mas[MA_KEYS.indexOf(key)];
    const v = maData[key]?.[idx - (m.n - 1)];
    if (!v) return "";
    return `<span class="ma"><span class="dot" style="background:${MA_COLORS[key]}"></span>${maLabel(m)} <b class="num">${price(v.value, t)}</b></span>`;
  }).join("") + (() => {
    const j = idx - (BB_N - 1), u = bbData?.upper[j], md = bbData?.mid[j], lw = bbData?.lower[j];
    return u ? `<span class="ma"><span class="dot" style="background:${BB_COLOR}"></span>BB ${BB_N} ${BB_K} <b class="num">${price(u.value, t)}</b> <b class="num">${price(md.value, t)}</b> <b class="num">${price(lw.value, t)}</b></span>` : "";
  })();
  el.innerHTML = `<span class="num">${L("Ö", "O")} <b>${price(k.open, t)}</b> H <b>${price(k.high, t)}</b> ${L("T", "L")} <b>${price(k.low, t)}</b> ${L("S", "C")} <b class="${tone(ch)}">${price(k.close, t)}</b>
      <span class="${tone(ch)}">${pct(ch)}</span>${k.volume ? ` · Vol. <b>${compact(k.volume)}</b>` : ""}</span>${mas}`;
  if (typeof oscLegend === "function") oscLegend(idx);
}

// ---------------------------------------------------------------- Detailansicht

let daily = null; // Tageskerzen für die Performance-Kacheln

function renderToolbar() {
  const seg = (list, sel, attr) => list.map(([k, l]) => `<button type="button" data-${attr}="${k}" aria-pressed="${sel(k)}">${l}</button>`).join("");
  $("tfs").innerHTML = seg(TFS, (k) => k === state.tf, "tf");
  renderRanges();
  $("types").innerHTML = seg(CTYPES, (k) => k === state.ctype, "ct");
  // MA-Knöpfe ausgrauen, wenn es für den Durchschnitt zu wenige Kerzen gibt (z. B. MA200 im Monatschart)
  const tfName = TFS.find(([k]) => k === state.tf)?.[1] || "";
  $("inds").innerHTML = indList().map(([k, l]) => {
    const m = MA_KEYS.includes(k) ? settings.mas[MA_KEYS.indexOf(k)] : null;
    const n = m ? m.n : k === "bb" ? BB_N : 0;
    const short = n && lastCandles.length && lastCandles.length < n;
    const tip = short ? L(`Zu wenige Kerzen: ${lastCandles.length} von ${n} im Zeitrahmen ${tfName} – kürzeren Zeitrahmen wählen`, `Not enough candles: ${lastCandles.length} of ${n} on the ${tfName} timeframe – pick a shorter timeframe`)
      : m ? L(`${m.type === "ema" ? "Exponentieller" : "Einfacher"} gleitender Durchschnitt der letzten ${n} Kerzen (${tfName})`, `${m.type === "ema" ? "Exponential" : "Simple"} moving average of the last ${n} candles (${tfName})`) : IND_TIPS[k];
    return `<button type="button" data-ind="${k}" aria-pressed="${state.inds.has(k) && !short}" ${short ? "disabled" : ""} title="${tip}">${l}</button>`;
  }).join("");
  const intraday = ["5m", "15m", "1h"].includes(state.tf);
  $("extSeg").innerHTML = `<button type="button" id="extBtn" aria-pressed="${state.ext && intraday}" ${intraday ? "" : "disabled"}
    title="${intraday ? L("Vor- und nachbörslichen Handel zeigen (nur Intraday)", "Show pre-market and after-hours trading (intraday only)") : L("Nur bei 5 Min, 15 Min und 1 Std", "Only on 5m, 15m and 1h")}">${L("Vor-/Nachbörse", "Extended hours")}</button>`;
}
$("tfs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tf]");
  if (!b || b.dataset.tf === state.tf) return;
  state.tf = b.dataset.tf;
  state.range = null; // eigene Kerzengröße → kein Zeitraum-Knopf mehr aktiv
  renderToolbar();
  loadChart();
});
$("extSeg").addEventListener("click", (e) => {
  if (!e.target.closest("#extBtn") || e.target.closest("#extBtn").disabled) return;
  state.ext = !state.ext;
  renderToolbar();
  loadChart();
});
$("types").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ct]");
  if (!b) return;
  state.ctype = b.dataset.ct;
  renderToolbar();
  const r = chart.timeScale().getVisibleLogicalRange();
  buildSeries();
  if (r) chart.timeScale().setVisibleLogicalRange(r);
});
$("inds").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ind]");
  if (!b) return;
  const k = b.dataset.ind;
  state.inds.has(k) ? state.inds.delete(k) : state.inds.add(k);
  renderToolbar();
  const r = chart.timeScale().getVisibleLogicalRange();
  buildSeries();
  if (r) chart.timeScale().setVisibleLogicalRange(r);
});

function renderHead() {
  const cur = state.current;
  const d = chartData && chartData.symbol === cur.symbol ? chartData : null;
  const q = state.quotes[cur.symbol] || {};
  const px = d?.price ?? q.price;
  const ch = d?.changePct ?? q.changePct;
  const ccy = d?.currency || q.currency || "";
  $("vName").textContent = dname(cur.name) || cur.symbol;
  const group = favOf(cur.symbol) || cur;
  const ccyInfo = d?.origCurrency ? `${d.origCurrency} → ${ccy}` : d?.fxError ? `${ccy} ${L("(keine Umrechnung möglich)", "(conversion unavailable)")}` : ccy;
  const bits = [dsym(cur.symbol), d?.exchange || cur.exchange, group.cls ? grp(group.cls) + (group.sub ? " · " + grp(group.sub) : "") : "", ccyInfo].filter(Boolean);
  $("vMeta").textContent = bits.join(" · ");
  $("vPrice").innerHTML = `<span class="num">${money(px, ccy, cur.type)}</span>`;
  $("vChange").innerHTML = `<span class="num ${tone(ch)}">${pct(ch)}</span> <span class="muted small">${L("heute", "today")}</span>`;
  $("vState").innerHTML = marketStatus(d);
  document.title = `${dsym(cur.symbol)} ${price(px, cur.type)} · Watchlist`;
  renderStats();
}

// Status unter dem Kurs: Handel läuft / Vor-, Nachbörse / geschlossen, dazu der Zeitpunkt des Kurses
const STATE_TEXT = { open: L("Handel läuft", "Market open"), pre: L("Vorbörse", "Pre-market"), post: L("Nachbörse", "After hours"), closed: L("Börse geschlossen", "Market closed") };
function marketStatus(d) {
  if (!d || !d.state || !d.time) return "";
  const t = new Date(d.time * 1000);
  const sameDay = t.toDateString() === new Date().toDateString();
  const when = sameDay ? t.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : t.toLocaleString(LOCALE, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const live = d.state === "open" && Date.now() / 1000 - d.time < 120;
  return `<span class="sdot ${live ? "live" : d.state === "closed" ? "off" : "ext"}"></span>${STATE_TEXT[d.state]} · ${L("Stand", "as of")} ${when}`;
}

function perf(days) {
  if (!daily || daily.length < 2) return null;
  const last = daily[daily.length - 1];
  const target = last.time - days * 86400;
  let base = null;
  for (let i = daily.length - 1; i >= 0; i--) if (daily[i].time <= target) { base = daily[i]; break; }
  return base ? (last.close / base.close - 1) * 100 : null;
}
function perfYtd() {
  if (!daily || daily.length < 2) return null;
  const last = daily[daily.length - 1];
  const y = new Date(last.time * 1000).getUTCFullYear();
  const start = Date.UTC(y, 0, 1) / 1000;
  let base = null;
  for (let i = daily.length - 1; i >= 0; i--) if (daily[i].time < start) { base = daily[i]; break; }
  return base ? (last.close / base.close - 1) * 100 : null;
}

function renderStats() {
  const d = chartData && chartData.symbol === state.current.symbol ? chartData : null;
  const t = state.current.type, ccy = d?.currency;
  const px = d?.price;
  const fromHigh = px && d?.high52 ? (px / d.high52 - 1) * 100 : null;
  const ath = allTimeHigh(px);
  const fromAth = px && ath ? (px / ath.value - 1) * 100 : null;
  const tiles = [
    [L("Tagesspanne", "Day range"), d?.dayLow != null ? `${price(d.dayLow, t)} – ${price(d.dayHigh, t)}` : "–"],
    [L("52 Wochen", "52 weeks"), d?.low52 != null ? `${price(d.low52, t)} – ${price(d.high52, t)}` : "–"],
    [L("Abstand 52W-Hoch", "From 52W high"), `<span class="${tone(fromHigh)}">${pct(fromHigh)}</span>`],
    [L("Allzeithoch (ATH)", "All-time high (ATH)"), ath ? `${price(ath.value, t)} <span class="muted small">${ath.date}</span>` : "–"],
    [L("Abstand ATH", "From ATH"), fromAth == null ? "–" : fromAth > -0.005 ? `<span class="up">${L("Auf Allzeithoch", "At all-time high")}</span>` : `<span class="${tone(fromAth)}">${pct(fromAth)}</span>`],
    [L("Volumen heute", "Volume today"), compact(d?.volume)],
    [L("1 Woche", "1 week"), perf(7)], [L("1 Monat", "1 month"), perf(30)], [L("Seit Jahresbeginn", "Year to date"), perfYtd()],
    [L("1 Jahr", "1 year"), perf(365)], [L("5 Jahre", "5 years"), perf(5 * 365)],
  ];
  $("stats").innerHTML = tiles.map(([k, v]) => {
    const val = typeof v === "number" || v === null ? `<span class="num ${tone(v)}">${pct(v)}</span>` : `<span class="num">${v}</span>`;
    return `<div class="stat"><div class="k">${k}</div><div class="v">${val}</div></div>`;
  }).join("");
  void ccy;
}

// Höchster Kurs der gesamten Tageshistorie (Yahoo liefert bei Tageskerzen alles seit Börsengang),
// inklusive des aktuellen Kurses, falls der gerade darüber liegt.
function allTimeHigh(px) {
  if (!daily || !daily.length) return null;
  let best = daily[0];
  for (const k of daily) if (k.high > best.high) best = k;
  if (px != null && px > best.high) return { value: px, date: L("heute", "today") };
  return { value: best.high, date: new Date(best.time * 1000).toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }) };
}

async function loadDaily(sym) {
  daily = null;
  try {
    const d = await api(`api/chart?symbol=${encodeURIComponent(sym)}&interval=1d${curQ()}`);
    if (state.current?.symbol !== sym) return;
    daily = convert(d);
    renderStats();
  } catch (e) {}
}

function syncStars() {
  if (!state.current) return;
  const on = isFav(state.current.symbol);
  const s = $("vStar");
  s.textContent = on ? "★" : "☆";
  s.classList.toggle("on", on);
  s.title = on ? L("Aus Favoriten entfernen", "Remove from watchlist") : L("Zu Favoriten hinzufügen", "Add to watchlist");
  s.setAttribute("aria-label", s.title);
  if (on || state.current.cls) renderHeadMetaOnly();
}
function renderHeadMetaOnly() { if (chartData) renderHead(); }

$("vStar").addEventListener("click", () => {
  const cur = state.current;
  if (!cur) return;
  if (isFav(cur.symbol)) removeFav(cur.symbol);
  else addFav({ symbol: cur.symbol, name: cur.name, type: cur.type || chartData?.type, exchange: cur.exchange, cls: cur.cls, sub: cur.sub });
});

function openSymbol(item, fromHash) {
  if (!item) return;
  state.current = { ...item };
  $("empty").hidden = true;
  $("view").hidden = false;
  if (!chart) initChart();
  renderToolbar();
  chartData = null;
  lastCandles = [];
  removeSeries();
  updateLegend();
  renderHead();
  syncStars();
  loadChart();
  loadDaily(item.symbol);
  scheduleLive(800); // erster Live-Kurs gleich, danach im Takt des Marktstatus
  document.querySelectorAll("#list .row").forEach((r) => r.classList.toggle("sel", r.dataset.sym === item.symbol));
  if (typeof drawSymbol === "function") drawSymbol(item.symbol);
  if (!fromHash) history.replaceState(null, "", "#s=" + encodeURIComponent(item.symbol));
  if (isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
}

$("back").addEventListener("click", () => document.body.classList.remove("show-main"));
$("home").addEventListener("click", (e) => { e.preventDefault(); document.body.classList.remove("show-main"); });

// ---------------------------------------------------------------- Live-Kurs
// Alle 5 s den Kurs des geöffneten Titels holen: Kopf, Listenzeile und laufende Kerze ziehen nach.
// Beginnt eine neue Kerze, wird der Chart neu geladen (höchstens alle 30 s).

const TF_SEC = { "5m": 300, "15m": 900, "1h": 3600 };
// Takt je Marktstatus: offen 5 s, Vor-/Nachbörse 15 s, geschlossen 5 Min. (spart Anfragen an Yahoo)
const LIVE_EVERY = { open: 5_000, pre: 15_000, post: 15_000, closed: 300_000 };
let liveBusy = false, lastNewCandleReload = 0, liveTimer = null;

function scheduleLive(ms) {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(async () => {
    await refreshLive();
    scheduleLive(LIVE_EVERY[chartData?.state] || 5_000);
  }, ms);
}

async function refreshLive() {
  const cur = state.current;
  if (!cur || liveBusy || document.hidden || !chartData || chartData.symbol !== cur.symbol || !mainSeries) return;
  liveBusy = true;
  const sym = cur.symbol, tf = state.tf;
  try {
    const L = await api(`api/live?symbol=${encodeURIComponent(sym)}${curQ()}`);
    if (state.current?.symbol !== sym || state.tf !== tf || !chartData || L.price == null) return;
    if (L.currency !== chartData.currency) return; // z. B. Wechselkurs gerade nicht verfügbar
    for (const k of ["price", "changePct", "dayHigh", "dayLow", "volume", "state", "time"]) if (L[k] != null) chartData[k] = L[k];
    patchLastCandle(L);
    const q = state.quotes[sym];
    if (q && !q.error) { q.price = L.price; q.changePct = L.changePct; updateRow(sym); }
    renderHead();
  } catch (e) { /* nächster Versuch in 5 s */ }
  finally { liveBusy = false; }
}

function patchLastCandle(L) {
  const last = lastCandles[lastCandles.length - 1];
  if (!last || !L.time) return;
  const ct = toChartTime(L.time, chartData.intraday, chartData.gmtoffset);
  const newCandle = chartData.intraday ? ct >= last.time + TF_SEC[state.tf] : state.tf === "1d" ? ct > last.time : false;
  if (newCandle) {
    if (Date.now() - lastNewCandleReload > 30_000) { lastNewCandleReload = Date.now(); loadChart(true); }
    return;
  }
  if (ct < last.time || last.out || last.close === L.price) return;
  last.close = L.price;
  last.high = Math.max(last.high, L.price);
  last.low = Math.min(last.low, L.price);
  mainSeries.update(state.ctype === "candles"
    ? { time: last.time, open: last.open, high: last.high, low: last.low, close: last.close }
    : { time: last.time, value: last.close });
  if (typeof updateOscData === "function") updateOscData();
  updateLegend();
}

function updateRow(sym) {
  const row = document.querySelector(`#list .row[data-sym="${CSS.escape(sym)}"]`);
  const q = state.quotes[sym], f = favOf(sym);
  if (!row || !q || !f) return;
  row.querySelector(".px").textContent = price(q.price, f.type);
  const ch = row.querySelector(".ch");
  ch.textContent = pct(q.changePct);
  ch.className = "ch " + tone(q.changePct);
}

// ---------------------------------------------------------------- Einstellungen anwenden (aus settings.js)

function reloadAll() {
  state.quotes = {};
  renderList();
  refreshQuotes();
  if (state.current) { loadChart(); loadDaily(state.current.symbol); }
}
function setCurrency(cur) {
  settings.cur = cur;
  saveSettings();
  reloadAll();
}
function setMovingAverages(mas) {
  settings.mas = mas;
  saveSettings();
  if (!chart || !state.current) return;
  renderToolbar();
  const r = chart.timeScale().getVisibleLogicalRange();
  buildSeries();
  if (r) chart.timeScale().setVisibleLogicalRange(r);
}
function setChartDefaults(def) {
  settings.chart = def;
  saveSettings();
}
function currentChartView() {
  return { tf: state.tf, ctype: state.ctype, inds: [...state.inds], log: state.log, ext: state.ext };
}

// ---------------------------------------------------------------- Theme

// Ohne eigene Wahl folgt die Seite der Systemeinstellung; der Schalter legt Hell oder Dunkel fest.
const isDark = () => (document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) === "dark";
function syncThemeSwitch() {
  const dark = isDark();
  const b = $("theme");
  b.setAttribute("aria-checked", dark);
  b.title = dark ? L("Zu hellem Design wechseln", "Switch to light theme") : L("Zu dunklem Design wechseln", "Switch to dark theme");
}
function setTheme(next) {
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch (e) {}
  syncThemeSwitch();
  applyTheme();
  if (typeof redraw === "function") redraw(); // Zeichnungen nutzen die Farben des Designs
}
$("theme").addEventListener("click", () => setTheme(isDark() ? "light" : "dark"));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { syncThemeSwitch(); applyTheme(); });
syncThemeSwitch();

// ---------------------------------------------------------------- Start

async function start() {
  try { await loadFavs(); }
  catch (e) { $("list").innerHTML = `<div style="padding:16px" class="down">${L("Favoriten konnten nicht geladen werden", "Could not load watchlist")}: ${esc(e.message)}</div>`; }
  const m = location.hash.match(/s=([^&]+)/);
  const sym = m ? decodeURIComponent(m[1]) : null;
  if (sym) openSymbol(favOf(sym) || { symbol: sym, name: sym }, true);
  else if (state.favs.length && !isMobile()) openSymbol(state.favs[0]);
  refreshQuotes();
  setInterval(refreshQuotes, 60_000);
  scheduleLive(5_000);
  // Zurück im Tab: sofort aktualisieren statt bis zu 5 Min. auf den nächsten Takt zu warten
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleLive(500); });
  setInterval(() => {
    if (state.current && !document.hidden) loadChart(true);
  }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshQuotes(); });
}
// Erst starten, wenn alle Skripte (osc.js, draw.js, settings.js) geladen sind – die Favoriten kommen jetzt sofort
// aus dem Browser, sonst öffnete die App den Titel, bevor draw.js seine Zeichnungen laden kann
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
