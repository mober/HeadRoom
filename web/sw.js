"use strict";
// Service Worker: macht Headroom installierbar (Startbildschirm, eigenes Fenster) und lädt die Oberfläche
// auch ohne Netz. Strategie „Netz zuerst“: Online kommt immer der aktuelle Stand vom Server (kein Versionswirrwarr
// nach einem Deploy), der Cache ist nur der Ersatz bei fehlender Verbindung.
// Kurse und Kontodaten (api/…) werden nie zwischengespeichert – sie gehen immer direkt an den Server.

const CACHE = "watchlist-shell-v1";
const SCOPE = new URL(self.registration.scope).pathname; // "/" lokal, "/headroom/" online

// Oberfläche gleich beim ersten Besuch ablegen, damit die App danach auch offline startet.
// Neue Dateien in index.html hier ergänzen (fehlt eine, wird sie beim nächsten Online-Aufruf nachgeholt).
const SHELL = ["./", "style.css", "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png",
  "vendor/lightweight-charts-4.2.0.js", "i18n.js", "schemes.js", "util.js", "state.js", "views.js", "lists.js", "list.js", "list-menu.js", "quotes.js", "search.js",
  "indicators.js", "chart.js", "detail.js", "live.js", "alerts.js", "positions.js", "swing.js", "portfolio.js", "regime.js", "heatmap.js", "ranking.js", "cryptodash.js", "app.js", "osc.js", "draw.js", "draw-shapes.js", "draw-input.js", "account.js", "settings.js"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); // alte Versionen aufräumen
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith(SCOPE + "api/")) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === "basic") cache.put(req, res.clone());
      return res;
    } catch (err) {
      // Offline: gespeicherte Datei; beim Aufruf der App (auch mit #s=…) die Startseite
      const hit = await cache.match(req, { ignoreSearch: true })
        || (req.mode === "navigate" ? (await cache.match(SCOPE)) || (await cache.match(SCOPE + "index.html")) : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
