"use strict";
// Kurse der Favoritenliste (/api/quotes): alle 60 s, je Anzeige-Währung, mit Umrechnung aus der anderen Währung,
// solange die eigene Abfrage noch läuft.

// ---------------------------------------------------------------- Kurse

const quoteBusy = {}; // je Währung – eine Abfrage in der alten Währung blockiert nicht die neue
// fresh: Takt im Hintergrund – der Server wartet dann auf Yahoo statt einen abgelaufenen Stand zu liefern
async function refreshQuotes(cur = settings.cur, fresh = false) {
  const syms = state.favs.map((f) => f.symbol);
  if (!syms.length || quoteBusy[cur]) return;
  quoteBusy[cur] = true;
  try {
    const d = await api("api/quotes?symbols=" + encodeURIComponent(syms.join(",")) + (cur ? "&cur=" + cur : "") + (fresh ? "&fresh=1" : ""));
    const into = (quoteCache[cur] ||= {}); // Antwort nach einem Umschalten landet im Speicher ihrer Währung
    for (const q of d.quotes) { into[q.symbol] = q; learnFx(q); }
    if (cur === settings.cur) renderList();
    saveQuoteSnap();
    emit("quotes"); // Setups höchstens alle 10 Min. oder bei geänderter Liste (swing.js)
    if (!fresh) freshSoon(); // abgelaufener Stand → 5 s später frisch (app.js)
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
  finally { quoteBusy[cur] = false; }
}

// Beim Umschalten der Währung: Titel ohne Kurs in der neuen Währung aus der alten umrechnen (ein Faktor je Titel),
// damit die Liste sofort stimmt. Die Tagesänderung bleibt dabei die alte, bis die echten Kurse da sind.
function deriveQuotes(from, to) {
  const src = quoteCache[from] || {}, dst = state.quotes;
  for (const f of state.favs) {
    const q = src[f.symbol], h = fxHint[f.symbol];
    if (dst[f.symbol] || !q || q.error || q.price == null) continue;
    let k, extra;
    if (to === "EUR") {
      if (!h) continue;
      k = h[0];
      extra = h[1] === "EUR" ? { currency: "EUR" } : { currency: "EUR", origCurrency: h[1], fx: k };
    } else {
      k = q.origCurrency ? 1 / q.fx : h ? 1 / h[0] : null;
      if (!k || !isFinite(k)) continue;
      extra = { currency: q.origCurrency || h?.[1] || "", origCurrency: undefined, fx: undefined };
    }
    dst[f.symbol] = { ...q, ...extra, price: q.price * k, spark: q.spark ? q.spark.map((v) => v * k) : q.spark };
  }
}

// Faktoren für Euro vorab holen (beim Öffnen der Einstellungen, wo die Währung umgestellt wird), wenn welche fehlen
function prefetchEurQuotes() {
  if (settings.cur === "EUR" || !state.favs.some((f) => !fxHint[f.symbol])) return;
  refreshQuotes("EUR");
}
