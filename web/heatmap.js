"use strict";
// Heatmap der aktiven Liste (Knopf ▦ über der Liste, #heatmap): eine Kachel je Titel, gruppiert nach Assetklasse.
// Farbe = Änderung im gewählten Zeitraum (heute, 7 Tage, 1 Monat), Größe = gleich oder nach Depotwert (in Euro).
// Daten: dieselben Kurse wie die Liste (state.quotes – Kurs, Tagesänderung, 1-Monats-Verlauf), keine eigene Abfrage.
// Layout: Squarified Treemap (Bruls et al.) – erst die Gruppen, darin die Titel.

const HM_PERIODS = [["1D", L("Heute", "Today")], ["1W", L("7 Tage", "7 days")], ["1M", L("1 Monat", "1 month")]];
const HM_SIZES = [["equal", L("Gleich groß", "Equal size")], ["value", L("Nach Depotwert", "By holding value")]];
// Farbstufen: bis zu dieser Änderung (in %) je Zeitraum die volle Farbe; darunter abgestuft, um 0 neutral grau
const HM_FULL = { "1D": 3, "1W": 8, "1M": 15 };
const HM_STEPS = 3; // je Richtung, plus neutral → 7 Stufen
const HM_HEAD = 18; // Höhe der Gruppenüberschrift in px

const hm = { period: store.get("hmPeriod", "1D"), size: store.get("hmSize", "equal") };
const hmOpen = () => !$("hm").hidden;

// ---------- Öffnen/Schließen (wie die Depot-Übersicht)

function openHeatmap(fromHash) {
  $("empty").hidden = true;
  $("view").hidden = true;
  if (typeof closePortfolio === "function") closePortfolio();
  if (typeof closeRanking === "function") closeRanking();
  $("hm").hidden = false;
  document.querySelectorAll("#list .row.sel").forEach((r) => r.classList.remove("sel"));
  if (!fromHash) history.replaceState(null, "", "#heatmap");
  if (isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
  $("hmBtn").setAttribute("aria-pressed", "true");
  if (hm.size === "value" && !pf.data) loadPortfolio();
  renderHeatmap();
}
function closeHeatmap() {
  if ($("hm").hidden) return;
  $("hm").hidden = true;
  $("hmBtn").setAttribute("aria-pressed", "false");
}
$("hmBtn").addEventListener("click", () => (hmOpen() ? null : openHeatmap()));
// Neue Kurse, andere Liste, Depot geladen → neu zeichnen (aus renderList bzw. loadPortfolio)
function hmRefresh() { if (hmOpen()) renderHeatmap(); }

// ---------- Rechnen

// Änderung in % im Zeitraum: heute aus der Liste, 7 Tage / 1 Monat aus dem 1-Monats-Verlauf (letzter Schluss bis dahin)
function hmChange(q, period) {
  if (!q || q.error || q.price == null) return null;
  if (period === "1D") return q.changePct ?? null;
  const t = q.spark_t, s = q.spark;
  if (!t || !s || !s.length) return null;
  const since = Date.now() / 1000 - (period === "1W" ? 7 : 30) * 86400;
  let base = null;
  for (let i = 0; i < t.length; i++) if (t[i] <= since) base = s[i];
  if (base == null && period === "1M") base = s[0]; // Verlauf beginnt knapp nach „vor 30 Tagen“
  return base ? (q.price / base - 1) * 100 : null;
}
// Stufe −3 … +3 (0 = kaum Bewegung)
function hmStep(v, period) {
  if (v == null) return null;
  const full = HM_FULL[period], a = Math.min(Math.abs(v) / full, 1);
  const k = a < 0.1 ? 0 : Math.ceil(a * HM_STEPS);
  return v < 0 ? -k : k;
}
function hmValueOf(sym) {
  const r = pf.data?.positions?.find((p) => p.symbol === sym);
  return r ? r.value : 0;
}

// Squarified Treemap: items [{w, …}] (w > 0) in das Rechteck → [{…item, x, y, w, h}]
function squarify(items, x, y, w, h) {
  const out = [], total = items.reduce((s, i) => s + i.w, 0);
  if (!total || w <= 0 || h <= 0) return out;
  const scale = (w * h) / total;
  const rest = items.map((i) => ({ ...i, a: i.w * scale })).sort((p, q) => q.a - p.a);
  const worst = (row, side) => {
    const s = row.reduce((t, r) => t + r.a, 0), mx = Math.max(...row.map((r) => r.a)), mn = Math.min(...row.map((r) => r.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  let row = [];
  while (rest.length) {
    const side = Math.min(w, h), next = rest[0];
    if (!row.length || worst([...row, next], side) <= worst(row, side)) { row.push(rest.shift()); continue; }
    ({ x, y, w, h } = layRow(row, x, y, w, h, out));
    row = [];
  }
  if (row.length) layRow(row, x, y, w, h, out);
  return out;
}
function layRow(row, x, y, w, h, out) {
  const s = row.reduce((t, r) => t + r.a, 0);
  if (w >= h) { // Spalte links
    const cw = s / h;
    let yy = y;
    for (const r of row) { const rh = r.a / cw; out.push({ ...r, x, y: yy, w: cw, h: rh }); yy += rh; }
    return { x: x + cw, y, w: w - cw, h };
  }
  const rh = s / w; // Zeile oben
  let xx = x;
  for (const r of row) { const rw = r.a / rh; out.push({ ...r, x: xx, y, w: rw, h: rh }); xx += rw; }
  return { x, y: y + rh, w, h: h - rh };
}

// ---------- Zeichnen

function renderHeatmap() {
  const el = $("hm");
  const head = `<div class="view-head">
      <button class="icon-btn back" id="hmBack" aria-label="${L("Zurück zur Liste", "Back to list")}">‹</button>
      <div class="title"><div class="title-row"><h1>▦ Heatmap</h1></div><div class="muted small">${esc(listName())} · ${state.favs.length} ${L("Titel", "symbols")}${settings.cur ? " · " + L("in Euro", "in euros") : ""}</div></div>
    </div>
    <div class="hm-bar">
      <div class="seg" role="group" aria-label="${L("Zeitraum", "Period")}">${HM_PERIODS.map(([k, t]) =>
        `<button type="button" data-hmperiod="${k}" aria-pressed="${k === hm.period}">${t}</button>`).join("")}</div>
      <div class="seg" role="group" aria-label="${L("Kachelgröße", "Tile size")}">${HM_SIZES.map(([k, t]) =>
        `<button type="button" data-hmsize="${k}" aria-pressed="${k === hm.size}">${t}</button>`).join("")}</div>
      ${hmLegend()}
    </div>`;
  if (!el.querySelector(".hm-map")) {
    el.innerHTML = head + `<div class="hm-map" id="hmMap" role="list"></div><div class="hm-tip" id="hmTip" hidden></div>
      <p class="muted small foot" id="hmFoot"></p>`;
    bindHeatmap();
  } else {
    el.querySelector(".view-head").remove(); // Kopf und Leiste ersetzen, Karte bleibt (kein Flackern)
    el.querySelector(".hm-bar").remove();
    el.insertAdjacentHTML("afterbegin", head);
    $("hmBack").onclick = () => document.body.classList.remove("show-main");
  }
  drawHeatmap();
}

function hmLegend() {
  const full = HM_FULL[hm.period], steps = [];
  for (let k = -HM_STEPS; k <= HM_STEPS; k++) steps.push(k);
  return `<div class="hm-legend" aria-label="${L("Farbskala", "Colour scale")}"><span class="muted small">−${full}${L(" %", "%")}</span>${steps.map((k) =>
    `<i class="hm-c${k}"></i>`).join("")}<span class="muted small">+${full}${L(" %", "%")}</span></div>`;
}

function drawHeatmap() {
  const map = $("hmMap"), W = map.clientWidth, H = map.clientHeight;
  const byValue = hm.size === "value";
  const groups = classesInUse().map((cls) => {
    const items = state.favs.filter((f) => f.cls === cls).map((f) => {
      const q = state.quotes[f.symbol], v = hmChange(q, hm.period);
      return { f, q, v, w: byValue ? hmValueOf(f.symbol) : 1 };
    }).filter((i) => i.w > 0);
    return { cls, items, w: items.reduce((s, i) => s + i.w, 0) };
  }).filter((g) => g.w > 0);
  const foot = $("hmFoot");
  if (!groups.length) {
    map.innerHTML = `<div class="hm-empty muted">${byValue ? L("Keine Positionen in dieser Liste – trag über die Aktentasche im Chart Stückzahlen ein oder wähle „Gleich groß“.",
      "No positions in this list – add quantities via the briefcase on the chart or choose “Equal size”.") : L("Die Liste ist leer.", "The list is empty.")}</div>`;
    foot.textContent = "";
    return;
  }
  let html = "";
  for (const g of squarify(groups, 0, 0, W, H)) {
    const gx = Math.round(g.x), gy = Math.round(g.y), gw = Math.round(g.x + g.w) - gx, gh = Math.round(g.y + g.h) - gy;
    const head = gh > HM_HEAD * 2 && gw > 60 ? HM_HEAD : 0;
    html += `<div class="hm-group" style="left:${gx}px;top:${gy}px;width:${gw}px;height:${gh}px">${head ? `<div class="hm-gname">${esc(grp(g.cls))}</div>` : ""}</div>`;
    for (const t of squarify(g.items, gx + 1, gy + head + 1, gw - 2, gh - head - 2)) {
      const x = Math.round(t.x), y = Math.round(t.y), w = Math.round(t.x + t.w) - x, h = Math.round(t.y + t.h) - y;
      const step = hmStep(t.v, hm.period), big = w > 90 && h > 54, fits = w > 44 && h > 30;
      const label = fits ? `<b style="font-size:${big ? Math.min(20, 10 + Math.min(w, h) / 9) : 11}px">${esc(dsym(t.f.symbol))}</b>${h > 42 ? `<span>${pct(t.v)}</span>` : ""}` : "";
      html += `<button type="button" class="hm-tile hm-c${step == null ? "x" : step}" role="listitem" data-hmsym="${esc(t.f.symbol)}"
        style="left:${x}px;top:${y}px;width:${w}px;height:${h}px" aria-label="${esc(dsym(t.f.symbol))} ${esc(dname(t.f.name) || "")}: ${pct(t.v)}">${label}</button>`;
    }
  }
  map.innerHTML = html;
  const known = groups.flatMap((g) => g.items).filter((i) => i.v != null);
  const up = known.filter((i) => i.v > 0).length, down = known.filter((i) => i.v < 0).length;
  foot.textContent = L(`${up} im Plus, ${down} im Minus. ${hm.period === "1D" ? "Heute: Tagesänderung wie in der Liste" : "7 Tage / 1 Monat: aktueller Kurs gegen den Schlusskurs von damals"}${byValue ? ", Größe nach Wert der Position in Euro" : ""}. Klick öffnet den Chart.`,
    `${up} up, ${down} down. ${hm.period === "1D" ? "Today: daily change as in the list" : "7 days / 1 month: current price against the close back then"}${byValue ? ", size by position value in euros" : ""}. Click opens the chart.`);
}

function bindHeatmap() {
  const el = $("hm");
  $("hmBack").onclick = () => document.body.classList.remove("show-main");
  el.onclick = (e) => {
    const p = e.target.closest("[data-hmperiod]"), s = e.target.closest("[data-hmsize]");
    if (p) { hm.period = p.dataset.hmperiod; store.set("hmPeriod", hm.period); return renderHeatmap(); }
    if (s) {
      hm.size = s.dataset.hmsize; store.set("hmSize", hm.size);
      if (hm.size === "value" && !pf.data) loadPortfolio();
      return renderHeatmap();
    }
    const t = e.target.closest("[data-hmsym]");
    if (t) { const f = favOf(t.dataset.hmsym); closeHeatmap(); openSymbol(f || { symbol: t.dataset.hmsym, name: t.dataset.hmsym }); }
  };
  // Tooltip: Name, Kurs und alle drei Zeiträume
  const tip = $("hmTip");
  el.onmousemove = (e) => {
    const t = e.target.closest("[data-hmsym]");
    if (!t) { tip.hidden = true; return; }
    const f = favOf(t.dataset.hmsym) || { symbol: t.dataset.hmsym, name: "" }, q = state.quotes[f.symbol] || {};
    tip.innerHTML = `<b>${esc(dsym(f.symbol))}</b> <span class="muted">${esc(dname(f.name) || "")}</span>
      <div>${money(q.price, q.currency, f.type)}</div>
      ${HM_PERIODS.map(([k, label]) => { const v = hmChange(q, k); return `<div class="hm-tip-row"><span class="muted">${label}</span><span class="${tone(v)}">${pct(v)}</span></div>`; }).join("")}
      ${hm.size === "value" ? `<div class="hm-tip-row"><span class="muted">${L("Wert", "Value")}</span><span>${eur(hmValueOf(f.symbol))}</span></div>` : ""}`;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = e.clientX - r.left + 14, y = e.clientY - r.top + el.scrollTop + 14;
    if (x + tw > el.clientWidth - 8) x = e.clientX - r.left - tw - 14;
    if (e.clientY + th + 20 > innerHeight) y -= th + 28;
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  };
  el.onmouseleave = () => { tip.hidden = true; };
}
addEventListener("resize", () => { if (hmOpen()) drawHeatmap(); });
