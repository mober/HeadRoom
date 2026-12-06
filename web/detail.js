"use strict";
// Detailansicht rechts: Werkzeugleiste (Zeitrahmen, Typ, Indikatoren), Kopf mit Kurs und Status, Kennzahl-Kacheln
// und openSymbol(), das einen Titel öffnet.

let daily = null; // Tageskerzen für die Performance-Kacheln
let facts = null; // Kennzahlen (api/facts): Marktkapitalisierung, KGV, Dividendenrendite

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
  const intraday = ["5m", "15m", "1h", "4h"].includes(state.tf);
  $("extSeg").innerHTML = `<button type="button" id="extBtn" aria-pressed="${state.ext && intraday}" ${intraday ? "" : "disabled"}
    title="${intraday ? L("Vor- und nachbörslichen Handel zeigen (nur Intraday)", "Show pre-market and after-hours trading (intraday only)") : L("Nur bei 5 Min bis 4 Std", "Only on 5m to 4h")}">${L("Vor-/Nachbörse", "Extended hours")}</button>`;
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
  document.title = `${dsym(cur.symbol)} ${price(px, cur.type)} · Headroom`;
  if (typeof renderPosHead === "function") renderPosHead(px, ccy); // positions.js
  if (typeof renderSwingHead === "function") renderSwingHead(); // swing.js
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
    [L("1 Woche", "1 week"), perf(7)], [L("1 Monat", "1 month"), perf(30)], [L("Seit Jahresbeginn", "Year to date"), perfYtd()],
    [L("1 Jahr", "1 year"), perf(365)], [L("5 Jahre", "5 years"), perf(5 * 365)],
  ];
  $("stats").innerHTML = tiles.map(([k, v]) => {
    const val = typeof v === "number" || v === null ? `<span class="num ${tone(v)}">${pct(v)}</span>` : `<span class="num">${v}</span>`;
    return `<div class="stat"><div class="k">${k}</div><div class="v">${val}</div></div>`;
  }).join("");
  void ccy;
  renderFacts(d);
}

// Zeile „Kennzahlen“: Volumen im Vergleich zum 30-Tage-Schnitt, dazu bei Aktien/ETFs die Kennzahlen vom Server.
// Felder ohne Wert entfallen (Indizes haben kein KGV, Crypto keine Dividende, Yahoo hat nicht jede Börse).
function avgVolume30() {
  if (!daily || daily.length < 6) return null;
  const prev = daily.slice(-31, -1).map((k) => k.volume).filter((v) => v > 0); // ohne den laufenden Tag
  return prev.length >= 5 ? prev.reduce((a, b) => a + b, 0) / prev.length : null;
}
function renderFacts(d) {
  const f = facts && facts.symbol === state.current.symbol ? facts : {};
  const tiles = [];
  const avg = avgVolume30(), vol = d?.volume;
  if (vol) { // Indizes ohne Tagesvolumen: Feld weglassen
    const share = vol && avg ? vol / avg : null, w = share == null ? 0 : Math.min(100, share / 2 * 100); // voller Balken = doppelter Schnitt
    tiles.push([L("Volumen / Ø 30 Tage", "Volume / 30-day avg"),
      `${compact(vol)} <span class="muted small">/ ${compact(avg)}</span>` +
      (share == null ? "" : `<div class="volbar" title="${num(share * 100, 0)} % ${L("des Schnitts", "of average")}"><span style="width:${w}%"></span><i></i></div>`)]);
  }
  if (f.marketCap) tiles.push([L("Marktkapitalisierung", "Market cap"), `${compact(f.marketCap)} <span class="muted small">${esc(f.marketCapCurrency || "")}</span>`]);
  if (f.pe != null) tiles.push([L("KGV (TTM)", "P/E (TTM)"), num(f.pe, 1)]);
  if (f.divYield != null) tiles.push([`<span title="${L("Dividenden der letzten 12 Monate im Verhältnis zum Kurs", "Dividends paid in the last 12 months relative to the price")}">${L("Dividendenrendite", "Dividend yield")}</span>`,
    f.divYield ? num(f.divYield, 2) + " %" : L("keine", "none")]);
  const el = $("facts");
  el.hidden = !tiles.length;
  el.innerHTML = `<h3 class="facts-h">${L("Kennzahlen", "Key stats")}</h3>` +
    tiles.map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v"><span class="num">${v}</span></div></div>`).join("");
}

async function loadFacts(sym) {
  const key = `${sym}|${settings.cur}`;
  facts = factsCache.get(key) || null;
  try {
    const f = await api(`api/facts?symbol=${encodeURIComponent(sym)}${curQ()}`);
    if (state.current?.symbol !== sym || `${sym}|${settings.cur}` !== key) return;
    facts = f;
    cachePut(factsCache, key, f);
    renderStats();
  } catch (e) { /* ohne Kennzahlen weiter */ }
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

// Tageskerzen und Kennzahlen je Titel und Währung zwischengespeichert: beim Umschalten der Währung sofort da
const dailyCache = new Map(), factsCache = new Map();
function cachePut(map, key, v) {
  map.delete(key);
  map.set(key, v);
  if (map.size > 12) map.delete(map.keys().next().value);
}

let dailyFreshTimer = null;
async function loadDaily(sym, fresh = false) {
  const key = `${sym}|${settings.cur}`;
  if (!fresh) {
    daily = dailyCache.get(key) || null;
    loadFacts(sym);
    if (daily) renderStats();
  }
  try {
    const d = await api(`api/chart?symbol=${encodeURIComponent(sym)}&interval=1d${curQ()}${fresh ? "&fresh=1" : ""}`);
    if (state.current?.symbol !== sym || `${sym}|${settings.cur}` !== key) return;
    daily = convert(d);
    cachePut(dailyCache, key, daily);
    renderStats();
    if (typeof renderSwingHead === "function") renderSwingHead(); // Stop/Ziel brauchen die ATR der Tageskerzen
    if (!fresh) { // wie beim Chart: abgelaufener Stand sofort, 5 s später frisch
      clearTimeout(dailyFreshTimer);
      dailyFreshTimer = setTimeout(() => { if (state.current?.symbol === sym && !document.hidden) loadDaily(sym, true); }, 5_000);
    }
  } catch (e) {}
}

function syncStars() {
  if (!state.current) return;
  const on = isFav(state.current.symbol);
  const s = $("vStar");
  s.textContent = on ? "★" : "☆";
  s.classList.toggle("on", on);
  s.title = on ? L(`Aus „${listName()}“ entfernen`, `Remove from “${listName()}”`) : L(`Zu „${listName()}“ hinzufügen`, `Add to “${listName()}”`);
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
  if (typeof closePortfolio === "function") closePortfolio();
  if (typeof closeHeatmap === "function") closeHeatmap();
  if (typeof closeRanking === "function") closeRanking();
  $("view").hidden = false;
  if (!chart) initChart();
  renderToolbar();
  chartData = null;
  lastCandles = [];
  removeSeries();
  updateLegend();
  renderHead();
  syncStars();
  if (typeof renderAlertBell === "function") renderAlertBell();
  loadChart();
  loadDaily(item.symbol);
  scheduleLive(800); // erster Live-Kurs gleich, danach im Takt des Marktstatus
  document.querySelectorAll("#list .row").forEach((r) => r.classList.toggle("sel", r.dataset.sym === item.symbol));
  if (typeof drawSymbol === "function") drawSymbol(item.symbol);
  if (typeof renderCryptoPanel === "function") renderCryptoPanel(); // Crypto-Lage (cryptodash.js)
  if (!fromHash) history.replaceState(null, "", "#s=" + encodeURIComponent(item.symbol));
  if (isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
}

$("back").addEventListener("click", () => document.body.classList.remove("show-main"));

// Watchlist ein-/ausblenden (nur breite Ansicht) – mehr Platz für den Chart, Wahl wird gemerkt
function setSideHidden(hide) {
  document.body.classList.toggle("side-hidden", hide);
  const b = $("sideToggle"), t = hide ? L("Watchlist einblenden", "Show watchlist") : L("Watchlist ausblenden", "Hide watchlist");
  b.setAttribute("aria-pressed", hide);
  b.title = t;
  b.setAttribute("aria-label", t);
  store.set("sideHidden", hide);
}
$("sideToggle").addEventListener("click", () => setSideHidden(!document.body.classList.contains("side-hidden")));
setSideHidden(store.get("sideHidden", false));
$("home").addEventListener("click", (e) => { e.preventDefault(); document.body.classList.remove("show-main"); });
