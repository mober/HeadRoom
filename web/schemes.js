"use strict";
// Farbschemata: Akzentfarbe plus passend getönte Hintergründe, je für helles und dunkles Design.
// Wird im <head> geladen und sofort angewendet, damit die Seite nicht erst blau aufblitzt.
// "blau" ist das Grunddesign aus style.css (keine Überschreibungen).

const SCHEMES = {
  blau: { name: L("Blau / Schwarz", "Blue / Black") },
  orange: {
    name: L("Orange / Anthrazit", "Orange / Charcoal"),
    dark: { accent: "#ff8a3d", bg: "#18191b", panel: "#212225", panel2: "#2b2d31", line: "#3a3c41" },
    light: { accent: "#e2610b", bg: "#f5f4f2", panel: "#ffffff", panel2: "#f1efec", line: "#e4e0db" },
  },
  gruen: {
    name: L("Grün / Schiefer", "Green / Slate"),
    dark: { accent: "#34c38f", bg: "#0f1513", panel: "#161e1b", panel2: "#1d2824", line: "#2a3832" },
    light: { accent: "#0f8a5a", bg: "#f2f6f4", panel: "#ffffff", panel2: "#eaf2ee", line: "#d8e5de" },
  },
  violett: {
    name: L("Violett / Nachtblau", "Violet / Midnight"),
    dark: { accent: "#9b7bff", bg: "#0e0f1c", panel: "#151729", panel2: "#1d2036", line: "#2b2f4a" },
    light: { accent: "#6a46e6", bg: "#f4f3fa", panel: "#ffffff", panel2: "#eeecf8", line: "#e0ddf0" },
  },
  gold: {
    name: L("Gold / Schwarz", "Gold / Black"),
    dark: { accent: "#e6b422", bg: "#0a0a0a", panel: "#131313", panel2: "#1c1c1c", line: "#2c2c2c", onAccent: "#111111" },
    light: { accent: "#9a6f00", bg: "#f6f5f1", panel: "#ffffff", panel2: "#f0eee6", line: "#e3dfd2" },
  },
  rose: {
    name: L("Rosé / Aubergine", "Rose / Aubergine"),
    dark: { accent: "#f06292", bg: "#160f14", panel: "#1f161c", panel2: "#2a1e26", line: "#3a2a34" },
    light: { accent: "#cc3366", bg: "#f8f3f5", panel: "#ffffff", panel2: "#f4ecf0", line: "#eadbe2" },
  },
};
const SCHEME_VARS = { accent: "--accent", bg: "--bg", panel: "--panel", panel2: "--panel-2", line: "--line", onAccent: "--on-accent" };

function currentScheme() {
  try { const s = localStorage.getItem("scheme"); return SCHEMES[s] ? s : "blau"; } catch (e) { return "blau"; }
}
function effectiveDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}
function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
// Farbe der Status-/Titelleiste der installierten App (PWA) = Hintergrund des Seitenkopfs
function syncThemeColor(color) {
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = color;
}
// Setzt die Farbvariablen des Schemas direkt am <html> (überschreibt style.css); "blau" entfernt sie wieder.
function applyScheme(key = currentScheme()) {
  const st = document.documentElement.style;
  for (const v of [...Object.values(SCHEME_VARS), "--accent-soft"]) st.removeProperty(v);
  document.documentElement.dataset.scheme = key;
  const p = SCHEMES[key] && SCHEMES[key][effectiveDark() ? "dark" : "light"];
  syncThemeColor(p ? p.panel : effectiveDark() ? "#161a22" : "#ffffff"); // Werte von --panel in style.css
  if (!p) return;
  for (const [k, v] of Object.entries(p)) st.setProperty(SCHEME_VARS[k], v);
  st.setProperty("--accent-soft", hexToRgba(p.accent, effectiveDark() ? 0.16 : 0.12));
}
applyScheme();
