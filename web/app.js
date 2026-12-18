"use strict";
// Einstieg: Einstellungen anwenden (aufgerufen aus settings.js), Hell/Dunkel und Start der App.
// Die übrigen Teile stehen in util.js, state.js, list.js, search.js, indicators.js, chart.js, detail.js, live.js.

// ---------------------------------------------------------------- Einstellungen anwenden (aus settings.js)

// Währung umschalten: sofort aus den Zwischenspeichern zeigen (Liste, Chart, Kennzahlen), dann still aktualisieren
function setCurrency(cur) {
  const from = settings.cur;
  settings.cur = cur;
  saveSettings();
  syncCurSwitch();
  deriveQuotes(from, cur);
  renderList();
  refreshQuotes();
  if (state.current) { switchChartCurrency(); loadDaily(state.current.symbol); }
  emit("currency");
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
  applyTheme(); // meldet „theme“: Zeichnungen und Depot-Chart färben sich mit
}
$("theme").addEventListener("click", () => setTheme(isDark() ? "light" : "dark"));

// Schalter oben: Kurse in Originalwährung ($) oder in Euro (€) – dasselbe wie in den Einstellungen
function syncCurSwitch() {
  const b = $("curSwitch"), eur = settings.cur === "EUR";
  b.setAttribute("aria-checked", eur);
  b.title = eur ? L("Kurse in Euro – zur Originalwährung wechseln", "Prices in euros – switch to original currency")
    : L("Kurse in Originalwährung – zu Euro wechseln", "Prices in original currency – switch to euros");
}
$("curSwitch").addEventListener("click", () => {
  setCurrency(settings.cur === "EUR" ? "" : "EUR");
  if (!$("drawer").hidden) renderDrawer(); // Einstellungen offen: deren Knöpfe nachziehen
});
syncCurSwitch();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { syncThemeSwitch(); applyTheme(); });
syncThemeSwitch();

// ---------------------------------------------------------------- Start

async function start() {
  if (!(await ensureAuth())) return; // ohne Anmeldung nur das Login-Fenster (account.js)
  try { await loadFavs(); }
  catch (e) { $("list").innerHTML = `<div style="padding:16px" class="down">${L("Favoriten konnten nicht geladen werden", "Could not load watchlist")}: ${esc(e.message)}</div>`; }
  startAlerts(); // Kursalarme (alerts.js), läuft nebenher
  startRegime(); // Marktampel (regime.js)
  startCrypto(); // Daten aus dem Crypto-Dashboard (cryptodash.js)
  loadPositions(); // Einstandskurse (positions.js)
  if (!routeFromHash() && state.favs.length && !isMobile()) openSymbol(state.favs[0]); // views.js
  refreshQuotes();
  // Kurse der Liste und Chart des offenen Titels jede Minute und zurück im Tab (poll in util.js)
  poll({ every: 60_000, run: () => refreshQuotes(settings.cur, true) }).start({ now: false });
  poll({ every: 60_000, when: () => !!state.current, run: () => loadChart(true, true) }).start({ now: false });
  scheduleLive(5_000);
  // Live-Kurs hat seinen eigenen, anpassbaren Takt (live.js): zurück im Tab sofort
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleLive(500); });
}
// Der Server liefert abgelaufene Kurse sofort und fragt Yahoo im Hintergrund – 5 s später sind sie frisch da
// (Chart und Tageskerzen laden sich selbst nach, siehe loadChart und loadDaily)
let freshTimer = null;
function freshSoon() {
  clearTimeout(freshTimer);
  freshTimer = setTimeout(() => refreshQuotes(settings.cur, true), 5_000);
}
// Link zurück zur Startseite des Servers – nur dort, wo die App unter /headroom/ liegt (lokal gibt es keine).
// Als eigene App gestartet (?app=1 aus start_url im Manifest) bleibt er weg: Die Startseite gehört nicht zur App.
// display-mode allein reicht nicht – es gilt auch, wenn Headroom innerhalb der App der Startseite geöffnet wird.
function ownApp() {
  let app = new URLSearchParams(location.search).has("app");
  try {
    if (app) sessionStorage.setItem("ownApp", "1");
    app = app || sessionStorage.getItem("ownApp") === "1";
  } catch (e) { /* ohne Speicher zählt nur die Adresse */ }
  return app && (matchMedia("(display-mode: standalone)").matches || navigator.standalone === true);
}
if (location.pathname.startsWith("/headroom/") && !ownApp()) {
  for (const a of document.querySelectorAll(".site-home")) {
    a.hidden = false;
    a.title = L("Zurück zur Startseite", "Back to the start page");
  }
}
// Installierbar als App (PWA) und Oberfläche auch offline – nur über https oder localhost möglich
if ("serviceWorker" in navigator) {
  addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

// Erst starten, wenn alle Skripte (osc.js, draw.js, settings.js) geladen sind – die Favoriten kommen jetzt sofort
// aus dem Browser, sonst öffnete die App den Titel, bevor draw.js seine Zeichnungen laden kann
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
