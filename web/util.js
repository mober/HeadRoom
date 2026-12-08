"use strict";
// Hilfen für alle Skripte: DOM ($, esc), localStorage (store), Server (api), Zahlenformate, Toast, Kontextmenü.
// Wird als erstes eigenes Skript geladen; alle anderen nutzen diese globalen Funktionen.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Ereignisse zwischen den Skripten: emit("symbol", item) meldet, on("symbol", fn) reagiert – so muss z. B. chart.js
// nicht wissen, wer alles nach dem Aufbau der Reihen etwas einzeichnet. Fehler eines Empfängers stören die anderen nicht.
//   theme          Farben neu (Hell/Dunkel, Farbschema)        series     Chart-Reihen neu aufgebaut
//   crosshair idx  Kerze unter dem Fadenkreuz                  live       letzte Kerze per Live-Kurs geändert
//   symbol item    anderer Titel geöffnet                      head px,ccy  Kopf des Titels neu (Kurs, Währung)
//   daily          Tageskerzen des Titels geladen              quotes     Kurse der Liste neu
//   list           Liste neu gezeichnet (andere Liste, Kurse)  currency   Anzeige-Währung umgestellt
//   positions      Positionen geändert                         portfolio  Depot-Übersicht neu berechnet
//   alerts         Kursalarme geändert                         unauthorized  Server: nicht (mehr) angemeldet
const listeners = {};
function on(ev, fn) { (listeners[ev] ||= []).push(fn); }
function emit(ev, ...args) {
  for (const fn of listeners[ev] || []) {
    try { fn(...args); } catch (e) { console.error(`Fehler bei „${ev}“:`, e); }
  }
}

// Takte: poll({every, run, when}) lädt regelmäßig nach – einheitlich für alle Daten, die sich von selbst ändern.
//   - läuft nur bei sichtbarem Tab; zurück im Tab sofort, wenn der letzte Lauf älter als every ist
//   - when(): nur dann (z. B. Ansicht offen); nie zwei Läufe gleichzeitig
//   - Fehler in run stoppen den Takt nicht: Hinweis in der Konsole, nächster Versuch nach every
// p.start() beginnt (fällig sofort; start({now: false}) erst nach every), p.stop() hält an, p.touch() zählt einen
// außerhalb gemachten Lauf mit (z. B. Laden beim Öffnen der Ansicht), p.now() läuft sofort, falls when() passt.
const pollers = [];
function poll({ every, run, when = () => true }) {
  const p = { every, last: 0, busy: false, active: false };
  p.now = async () => {
    if (p.busy || !p.active || document.hidden || !when()) return;
    p.busy = true;
    p.last = Date.now();
    try { await run(); } catch (e) { console.warn("Takt fehlgeschlagen:", e); }
    p.busy = false;
  };
  p.check = () => { if (Date.now() - p.last >= p.every) p.now(); };
  p.start = ({ now = true } = {}) => { p.active = true; if (!now) p.touch(); p.check(); return p; };
  p.stop = () => { p.active = false; };
  p.touch = () => { p.last = Date.now(); };
  pollers.push(p);
  return p;
}
setInterval(() => pollers.forEach((p) => p.check()), 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollers.forEach((p) => p.check()); });

// Alle Schlüssel im localStorage, je mit Zuordnung – neuer Schlüssel: hier eintragen (der Rauchtest prüft das).
//   sync     Einstellung des Kontos: mit dem Server abgeglichen (account.js), beim Abmelden vom Gerät genommen
//   account  Daten des Kontos, nur als Zwischenstand (Symbole der Liste, Depotwerte …): beim Abmelden und beim
//            Anmelden eines anderen Kontos gelöscht, nie zum Server
//   device   gehört zum Gerät (Fensteraufteilung, öffentliche Marktdaten, Ansichts-Optionen)
//   legacy   nur noch gelesen, um alte Einstellungen zu übernehmen (state.js)
const STORAGE_KEYS = {
  settings: "sync", theme: "sync", scheme: "sync", lang: "sync", listSort: "sync", listGrouped: "sync", filter: "sync",
  closedGroups: "sync", magnet: "sync", drawColor: "sync", drawHidden: "sync",
  owner: "account", activeList: "account", quoteSnap: "account", fxHint: "account", pfSnap: "account", rankSnap: "account",
  sideHidden: "device", regimeSnap: "device", cryptoSnap: "device", pfSort: "device", pfRange: "device", pfChg: "device",
  hmPeriod: "device", hmSize: "device", rkSort: "device",
  tf: "legacy", ctype: "legacy", inds: "legacy", log: "legacy", ext: "legacy",
};
const storageKeys = (...kinds) => Object.keys(STORAGE_KEYS).filter((k) => kinds.includes(STORAGE_KEYS[k]));

const store = {
  frozen: false, // nach clearAccountData bis zum Neuladen: kein Takt schreibt die gelöschten Daten wieder hin
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { if (store.frozen) return; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  remove(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

// Konto-Daten und Einstellungen vom Gerät nehmen (Abmelden, anderes Konto). Danach muss die Seite neu laden.
function clearAccountData() {
  for (const k of storageKeys("sync", "account")) store.remove(k);
  try { sessionStorage.removeItem("prefsReload"); } catch (e) {}
  store.frozen = true;
}

// Nach einem 401 (abgemeldet, z. B. Session abgelaufen oder in einem alten Tab) fragen die Zeitgeber nicht weiter ab;
// das Login lädt die Seite neu und setzt damit auch das hier zurück.
let authLost = false;
const AUTH_FREE = (path) => path.startsWith("api/login") || path.startsWith("api/me") || path.startsWith("api/logout");

async function api(path, body) {
  if (authLost && !AUTH_FREE(path)) throw new Error(L("Nicht angemeldet", "Not signed in"));
  const opts = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
  const r = await fetch(path, opts);
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (data && typeof data === "object" && !Array.isArray(data)) showCooldown(data.cooldownUntil);
  // Nicht (mehr) angemeldet → Login zeigen (api/me prüft das beim Start selbst)
  if (r.status === 401 && !AUTH_FREE(path)) {
    authLost = true;
    emit("unauthorized");
  }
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
// Handy-Ansicht (Liste oder Chart, nie beides): schmale Fenster und Handys im Querformat
const MOBILE_MQ = "(max-width: 760px), (max-height: 520px) and (pointer: coarse)";
const isMobile = () => matchMedia(MOBILE_MQ).matches;

// Kontextmenü (#menu) – genutzt von Liste, Sortierung und Benutzermenü (account.js)
function closeMenu() { $("menu").hidden = true; }
function placeMenu(anchor) {
  const m = $("menu");
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8)) + "px";
  m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + "px";
}
document.addEventListener("mousedown", (e) => { if (!$("menu").hidden && !e.target.closest("#menu")) closeMenu(); });
