"use strict";
// Sprache: Deutsch oder Englisch. Ohne eigene Wahl gilt die Sprache des Systems/Browsers (Deutsch, sonst Englisch).
// Als erstes Skript im <head> laden. Texte im Code: L("deutsch", "english"). Feste Texte im HTML übersetzt
// translateStatic() beim Laden über STATIC_EN (Schlüssel = deutscher Text mit zusammengefassten Leerzeichen).

function langPref() {
  try { return localStorage.getItem("lang") || "system"; } catch (e) { return "system"; }
}
function systemLang() {
  const l = ((navigator.languages && navigator.languages[0]) || navigator.language || "en").toLowerCase();
  return l.startsWith("de") ? "de" : "en";
}
const LANG = langPref() === "system" ? systemLang() : langPref() === "de" ? "de" : "en";
const LOCALE = LANG === "de" ? "de-DE" : "en-US";
const L = (de, en) => (LANG === "de" ? de : en);
document.documentElement.lang = LANG;

// Gruppennamen bleiben in den Favoriten deutsch gespeichert (sonst teilte ein Sprachwechsel die Gruppen);
// übersetzt wird nur die Anzeige
const GROUP_EN = {
  Indizes: "Indices", Aktien: "Stocks", "ETFs & Fonds": "ETFs & Funds", Rohstoffe: "Commodities", Crypto: "Crypto",
  Devisen: "Currencies", Anleihen: "Bonds", Futures: "Futures", Sonstige: "Other",
  USA: "USA", Europa: "Europe", Asien: "Asia", "Amerika (sonst.)": "Americas (other)", Ozeanien: "Oceania",
  Edelmetalle: "Precious metals", Energie: "Energy", Industriemetalle: "Industrial metals", Agrar: "Agriculture",
  Technologie: "Technology", Gesundheit: "Healthcare", Finanzen: "Financials", "Zyklischer Konsum": "Consumer cyclical",
  Basiskonsum: "Consumer defensive", Kommunikation: "Communication", Industrie: "Industrials", Grundstoffe: "Basic materials",
  Immobilien: "Real estate", Versorger: "Utilities", "Ohne Sektor": "No sector",
};
const grp = (name) => (LANG === "en" && GROUP_EN[name]) || name;
// Deutsche Namen aus der Standardliste (Server, DEFAULT_FAVS) für die englische Anzeige
const NAME_EN = { "Rohöl WTI": "Crude Oil WTI", "Rohöl Brent": "Brent Crude Oil", Silber: "Silver", "Sensex (Indien)": "Sensex (India)" };
const dname = (name) => (LANG === "en" && NAME_EN[name]) || name;

const STATIC_EN = {
  "Menü und Einstellungen": "Menu and settings",
  "Startseite": "Home",
  "Aktie, Rohstoff, Crypto suchen … ( / )": "Search stocks, commodities, crypto … ( / )",
  "Titel suchen": "Search symbols",
  "Depot-Übersicht": "Portfolio overview",
  "Heatmap der Liste": "Heatmap of the list",
  "Ranking nach relativer Stärke": "Ranking by relative strength",
  "Dunkles Design": "Dark theme",
  "Favoriten": "Watchlist",
  "Liste sortieren": "Sort list",
  "Assetklassen": "Asset classes",
  "Willkommen": "Welcome",
  "Such oben nach einer Aktie, einem Rohstoff oder einer Kryptowährung und speichere sie mit ☆ in deinen Favoriten. Die Liste sortiert sich automatisch nach Assetklasse und – bei Aktien – nach Sektor.":
    "Search above for a stock, commodity or cryptocurrency and save it to your watchlist with ☆. The list is grouped automatically by asset class and – for stocks – by sector.",
  "Für den Anfang:": "To get started:",
  "Zurück zur Liste": "Back to list",
  "Favorit": "Favorite",
  "Zeitrahmen": "Timeframe",
  "Chartart": "Chart type",
  "Indikatoren": "Indicators",
  "Chart-Ansicht": "Chart view",
  "Preisachse automatisch anpassen (A)": "Auto-scale price axis (A)",
  "Logarithmische Preisachse (L)": "Logarithmic price axis (L)",
  "Ansicht zurücksetzen (Alt+R)": "Reset view (Alt+R)",
  "Ansicht zurücksetzen": "Reset view",
  "Vollbild (F)": "Full screen (F)",
  "Vollbild": "Full screen",
  "Zum aktuellen Kurs springen": "Jump to latest price",
  "Zeichenwerkzeuge": "Drawing tools",
  "Zeitraum": "Range",
  "Kurse von Yahoo Finance, je nach Börse bis zu 15 Min. verzögert. Kein Anlagerat.":
    "Prices from Yahoo Finance, delayed up to 15 min depending on the exchange. Not investment advice.",
  "Einstellungen": "Settings",
  "Anmelden": "Sign in",
  "Benutzername": "Username",
  "Passwort": "Password",
  "Menü schließen": "Close menu",
  "Schließen (Esc)": "Close (Esc)",
};

// Fehlermeldungen des Servers (deutsch) für die englische Oberfläche
const SERVER_EN = [
  [/^Yahoo-Limit erreicht – Pause bis (.+)$/, "Yahoo rate limit reached – paused until $1"],
  [/^Yahoo-Limit erreicht – kurze Pause$/, "Yahoo rate limit reached – short pause"],
  [/^Yahoo antwortet mit HTTP (\d+)$/, "Yahoo responded with HTTP $1"],
  [/^Yahoo nicht erreichbar(.*)$/, "Yahoo not reachable$1"],
  [/^Kein Wechselkurs (.+)$/, "No exchange rate $1"],
  [/^Keine Kursdaten$/, "No price data"],
  [/^Datei beschädigt: (.+)$/, "Data file damaged: $1"],
  [/^Titel nicht gefunden$/, "Symbol not found"],
  [/^Titel nicht in der Liste$/, "Symbol not in watchlist"],
  [/^Ziel nicht in der Liste$/, "Target not in watchlist"],
  [/^Ungültiges Symbol oder Intervall$/, "Invalid symbol or interval"],
  [/^Ungültiges Symbol$/, "Invalid symbol"],
  [/^Ungültige Zeichnung$/, "Invalid drawing"],
  [/^Ungültige Punkte$/, "Invalid points"],
  [/^Ungültiger Punkt$/, "Invalid point"],
  [/^Zu viele Zeichnungen$/, "Too many drawings"],
  [/^Keine gültige Exportdatei$/, "Not a valid export file"],
  [/^Symbol fehlt$/, "Symbol missing"],
  [/^Unbekannte Aktion$/, "Unknown action"],
  [/^Anfrage zu groß$/, "Request too large"],
  [/^Nicht gefunden$/, "Not found"],
  [/^Sammelabfrage fehlgeschlagen$/, "Batch request failed"],
  [/^Nicht angemeldet$/, "Not signed in"],
  [/^Benutzername oder Passwort falsch$/, "Wrong username or password"],
  [/^Zu viele Fehlversuche – bitte in (\d+) Min\. erneut versuchen$/, "Too many failed attempts – please try again in $1 min"],
  [/^Bisheriges Passwort falsch$/, "Current password is wrong"],
  [/^Passwort zu kurz \(mindestens (\d+) Zeichen\)$/, "Password too short (at least $1 characters)"],
  [/^Passwort zu lang$/, "Password too long"],
  [/^Benutzername: 2–32 Zeichen, nur a–z, 0–9, Punkt, Strich, Unterstrich$/, "Username: 2–32 characters, only a–z, 0–9, dot, dash, underscore"],
  [/^Benutzer gibt es schon$/, "User already exists"],
  [/^Benutzer nicht gefunden$/, "User not found"],
  [/^Die eigene Rolle kann man nicht ändern$/, "You cannot change your own role"],
  [/^Den eigenen Benutzer kann man nicht löschen$/, "You cannot delete your own user"],
  [/^Nur für Admins$/, "Admins only"],
  [/^Ungültige Einstellungen$/, "Invalid settings"],
  [/^Ungültige Anfrage$/, "Invalid request"],
];
function serverMsg(msg) {
  if (LANG === "de" || !msg) return msg;
  for (const [re, en] of SERVER_EN) if (re.test(msg)) return msg.replace(re, en);
  return msg;
}

function translateStatic(root = document.body) {
  if (LANG === "de") return;
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const key = norm(n.nodeValue);
    if (key && STATIC_EN[key]) n.nodeValue = n.nodeValue.replace(n.nodeValue.trim(), STATIC_EN[key]);
  }
  for (const el of root.querySelectorAll("[title],[placeholder],[aria-label]")) {
    for (const a of ["title", "placeholder", "aria-label"]) {
      const v = el.getAttribute(a);
      if (v && STATIC_EN[norm(v)]) el.setAttribute(a, STATIC_EN[norm(v)]);
    }
  }
}
document.addEventListener("DOMContentLoaded", () => translateStatic());
