"use strict";
// Ansichten im Hauptbereich (#main): immer genau eine ist sichtbar – Willkommen, Chart eines Titels, Depot, Heatmap
// oder Ranking. Jede meldet sich hier mit registerView an; showView blendet um, ruft onHide der alten und onShow der
// neuen Ansicht, setzt die Adresse (#depot …), den Zustand ihres Knopfs und auf dem Handy den Hauptbereich nach vorn.
// Die Adresse beim Laden wertet routeFromHash aus (app.js). Neue Ansicht: Element in index.html + registerView.

const views = {};      // Name → {el, hash, btn, onShow, onHide}
let currentView = null;

// el: id des Elements; hash: feste Adresse (z. B. "#depot") oder null (Chart setzt #s=… selbst);
// btn: id eines Knopfs mit aria-pressed; onShow({fromHash, ...}) / onHide(): Laden, Takte starten und stoppen
function registerView(name, { el, hash = null, btn = null, onShow = null, onHide = null }) {
  views[name] = { el, hash, btn, onShow, onHide };
}

function showView(name, opts = {}) {
  const v = views[name];
  if (!v) return;
  const prev = currentView;
  if (prev && prev !== name) views[prev].onHide?.();
  currentView = name;
  for (const [n, w] of Object.entries(views)) {
    $(w.el).hidden = n !== name;
    if (w.btn) $(w.btn).setAttribute("aria-pressed", n === name);
  }
  if (name !== "detail") document.querySelectorAll("#list .row.sel").forEach((r) => r.classList.remove("sel"));
  if (v.hash && !opts.fromHash) history.replaceState(null, "", v.hash);
  if (name !== "empty" && isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
  v.onShow?.(opts);
}
const viewOpen = (name) => currentView === name;

// Adresse beim Start: #depot, #heatmap, #ranking oder #s=SYMBOL. true, wenn eine Ansicht geöffnet wurde.
function routeFromHash() {
  const h = location.hash;
  const named = Object.entries(views).find(([, v]) => v.hash && v.hash === h);
  if (named) { showView(named[0], { fromHash: true }); return true; }
  const m = h.match(/s=([^&]+)/);
  if (m) { const sym = decodeURIComponent(m[1]); openSymbol(favOf(sym) || { symbol: sym, name: sym }, true); return true; }
  return false;
}

registerView("empty", { el: "empty" }); // Willkommen (ohne Titel in der Liste)

// Zurück-Knöpfe der Ansichten (nur Handy): Liste wieder nach vorn
document.addEventListener("click", (e) => { if (e.target.closest(".view .back")) document.body.classList.remove("show-main"); });
