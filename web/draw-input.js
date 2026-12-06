"use strict";
// Zeichenwerkzeuge (Teil 3 von 3, siehe draw.js): Werkzeugleiste, Eigenschaften der gewählten Zeichnung, Zeichnen und
// Verschieben mit Maus und Finger.

// ---------------------------------------------------------------- Werkzeugleiste & Eigenschaften

function renderBar() {
  setTimeout(syncHistButtons, 0);
  $("drawBar").innerHTML = DRAW_TOOLS.map(([k, t, i]) =>
    `<button type="button" data-tool="${k}" title="${t}" aria-label="${t}" aria-pressed="${draw.tool === k}">${i}</button>`).join("") +
    `<hr>
    <button type="button" id="dUndo" title="${L("Rückgängig (⌘Z / Strg+Z)", "Undo (⌘Z / Ctrl+Z)")}" aria-label="${L("Rückgängig", "Undo")}">${ICON('<path d="M6 4L2.5 7.5 6 11"/><path d="M3 7.5h7.5a4.5 4.5 0 0 1 0 9H8"/>')}</button>
    <button type="button" id="dRedo" title="${L("Wiederholen (⇧⌘Z / Strg+Y)", "Redo (⇧⌘Z / Ctrl+Y)")}" aria-label="${L("Wiederholen", "Redo")}">${ICON('<path d="M12 4l3.5 3.5L12 11"/><path d="M15 7.5H7.5a4.5 4.5 0 0 0 0 9H10"/>')}</button>
    <hr>
    <button type="button" id="dMagnet" title="${L("Magnet: an Kerzen einrasten", "Magnet: snap to candles")}" aria-label="Magnet" aria-pressed="${draw.magnet}">${ICON('<path d="M5 2.5v6a4 4 0 0 0 8 0v-6M5 5.5h2.5M10.5 5.5H13"/>')}</button>
    <button type="button" id="dHide" title="${draw.hidden ? L("Zeichnungen einblenden", "Show drawings") : L("Zeichnungen ausblenden", "Hide drawings")}" aria-label="${L("Zeichnungen ein-/ausblenden", "Show/hide drawings")}" aria-pressed="${draw.hidden}">${draw.hidden
      ? ICON('<path d="M2 9s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><path d="M3 15L15 3"/>')
      : ICON('<path d="M2 9s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><circle cx="9" cy="9" r="2.2"/>')}</button>
    <button type="button" id="dClear" title="${L("Alle Zeichnungen dieses Titels löschen", "Delete all drawings for this symbol")}" aria-label="${L("Alle Zeichnungen löschen", "Delete all drawings")}">${ICON('<path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5"/>')}</button>`;
}

function renderProps() {
  const el = $("drawProps");
  const d = draw.items.find((x) => x.id === draw.sel);
  if (!d || draw.hidden) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = DRAW_COLORS.map((c) => `<button type="button" class="sw${c === d.color ? " on" : ""}" data-color="${c}" style="background:${c}" aria-label="${L("Farbe", "Color")} ${c}"></button>`).join("") +
    (d.type === "text" ? `<button type="button" data-act="edit" title="${L("Text bearbeiten", "Edit text")}">✎</button>` : "") +
    (ALERT_LINES.has(d.type) ? `<button type="button" data-act="alert" title="${L("Kursalarm an dieser Linie", "Price alert at this line")}" aria-label="${L("Kursalarm an dieser Linie", "Price alert at this line")}">🔔</button>` : "") +
    `<button type="button" data-act="clone" title="${L("Klonen (⌘D / Strg+D, oder ⌥/Alt + Ziehen)", "Clone (⌘D / Ctrl+D, or ⌥/Alt + drag)")}" aria-label="${L("Zeichnung klonen", "Clone drawing")}">${ICON('<rect x="6" y="6" width="9" height="9" rx="1.5"/><path d="M12 6V4.5A1.5 1.5 0 0 0 10.5 3h-6A1.5 1.5 0 0 0 3 4.5v6A1.5 1.5 0 0 0 4.5 12H6"/>')}</button>` +
    `<button type="button" data-act="del" title="${L("Löschen (Entf)", "Delete (Del)")}" aria-label="${L("Zeichnung löschen", "Delete drawing")}">${ICON('<path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5"/>')}</button>`;
}

function setTool(tool) {
  draw.tool = tool;
  draw.pending = null;
  if (tool !== "cursor" && draw.hidden) { draw.hidden = false; store.set("drawHidden", false); }
  // Beim Zeichnen soll Ziehen nicht den Chart verschieben; Mausrad-Zoom bleibt
  const free = tool === "cursor";
  chart.applyOptions({ handleScroll: { pressedMouseMove: free, horzTouchDrag: free }, handleScale: { pinch: free } });
  $("chart").classList.toggle("drawing", !free);
  if ((tool === "hline" || tool === "vline") && matchMedia("(pointer: coarse)").matches)
    toast(L("Finger auflegen und die Linie an die gewünschte Stelle ziehen", "Touch and drag the line to where you want it"));
  renderBar();
  redraw();
}

function select(id) {
  draw.sel = id;
  const d = draw.items.find((x) => x.id === id);
  if (d) { draw.color = d.color; }
  renderProps();
  redraw();
}

$("drawBar").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || !chart) return;
  if (b.dataset.tool) return setTool(b.dataset.tool === draw.tool && b.dataset.tool !== "cursor" ? "cursor" : b.dataset.tool);
  if (b.id === "dUndo") return undoDraw();
  if (b.id === "dRedo") return redoDraw();
  if (b.id === "dMagnet") { draw.magnet = !draw.magnet; store.set("magnet", draw.magnet); renderBar(); toast(draw.magnet ? L("Magnet an: Punkte rasten an Kerzen ein", "Magnet on: points snap to candles") : L("Magnet aus", "Magnet off")); }
  if (b.id === "dHide") { draw.hidden = !draw.hidden; store.set("drawHidden", draw.hidden); if (draw.hidden) draw.sel = null; renderBar(); renderProps(); redraw(); }
  if (b.id === "dClear") {
    if (!draw.items.length) return toast(L("Keine Zeichnungen vorhanden", "No drawings"));
    if (!confirm(L(`Alle ${draw.items.length} Zeichnungen für ${dsym(draw.symbol)} löschen?`, `Delete all ${draw.items.length} drawings for ${dsym(draw.symbol)}?`))) return;
    remember();
    draw.items = []; draw.sel = null; renderProps(); redraw(); save();
  }
});

$("drawProps").addEventListener("click", (e) => {
  const d = draw.items.find((x) => x.id === draw.sel);
  if (!d) return;
  const c = e.target.closest("[data-color]");
  if (c) { remember(); d.color = c.dataset.color; draw.color = d.color; store.set("drawColor", d.color); renderProps(); redraw(); save(); return; }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "del") removeSelected();
  if (act === "clone") cloneDrawing(d, true);
  if (act === "edit") editText(d);
  if (act === "alert") { // alerts.js
    e.stopPropagation();
    const b = e.target.closest("[data-act]");
    if (d.type === "hline") openAlertForm(b, d.points[0].p); else openLineAlertForm(b, d);
  }
});

function removeSelected() {
  if (!draw.sel) return;
  remember();
  draw.items = draw.items.filter((x) => x.id !== draw.sel);
  draw.sel = null;
  renderProps(); redraw(); save();
}
function editText(d) {
  const t = prompt(L("Text:", "Text:"), d.text || "");
  if (t == null) return;
  if (!t.trim()) { draw.sel = d.id; return removeSelected(); }
  remember();
  d.text = t.trim().slice(0, 300); redraw(); save();
}

// ---------------------------------------------------------------- Maus/Touch

function localXY(e) {
  const r = $("chart").getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function inPane(p) { const sz = paneSize(); return p.x >= 0 && p.y >= 0 && p.x <= sz.W && p.y <= sz.H; }
// Long-Position aus dem Trade-Planer (swing.js): Einstieg an der letzten Kerze, rechter Rand 10 Kerzen weiter.
// Kurse in der angezeigten Währung; gespeichert wird wie immer in Originalwährung.
function addPositionDrawing(entry, target, stop) {
  if (!chart || !mainSeries || !lastCandles.length) return;
  const n = lastCandles.length - 1, tA = logicalToTime(n), tB = logicalToTime(n + 10);
  const pt = (t, p) => ({ t, p: p / fxAt(t) });
  remember();
  const d = { id: newId(), type: "position", points: [pt(tA, entry), pt(tB, target), pt(tB, stop)], color: draw.color };
  draw.items.push(d);
  select(d.id);
  save();
  redraw();
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Kopie einer Zeichnung (gleiche Form, Farbe, Text) – mit offset leicht versetzt, damit man sie sieht;
// ohne offset genau darüber (für ⌥/Alt + Ziehen, dort wird die Kopie gleich verschoben)
const CLONE_OFFSET = { x: 24, y: -18 };
function cloneDrawing(d, offset) {
  remember();
  let points = d.points.map((p) => ({ t: p.t, p: p.p }));
  if (offset) {
    const moved = d.points.map(toXY).map((o) => fromXY(o.x + CLONE_OFFSET.x, o.y + CLONE_OFFSET.y, false));
    if (moved.every(Boolean)) points = moved;
  }
  const c = { ...d, id: newId(), points };
  draw.items.push(c);
  select(c.id);
  save();
  return c;
}

function finish(type, points, extra = {}) {
  const d = { id: newId(), type, points, color: draw.color, ...extra };
  remember();
  draw.items.push(d);
  draw.pending = null;
  setTool("cursor");
  select(d.id);
  save();
}

// Neue Zeichnung: Klick – Klick (oder Ziehen) im Chart
$("chart").addEventListener("pointerdown", (e) => {
  if (!chart || !mainSeries || e.button !== 0) return;
  const p = localXY(e);
  if (draw.tool === "cursor") {
    if (draw.sel) { draw.sel = null; renderProps(); redraw(); }
    return;
  }
  if (!inPane(p)) return;
  const pt = fromXY(p.x, p.y, true);
  if (!pt) return;
  e.preventDefault();
  if (ONE_POINT.has(draw.tool)) {
    if (draw.tool === "text") {
      const t = prompt("Text:");
      if (!t || !t.trim()) return setTool("cursor");
      return finish("text", [pt], { text: t.trim().slice(0, 300) });
    }
    // Finger: Linie folgt dem Finger (Kurs/Datum an der Achse), gesetzt wird beim Loslassen –
    // sonst landet sie blind dort, wo der Finger zuerst aufkam
    if (e.pointerType !== "mouse") {
      draw.pending = { type: draw.tool, points: [pt], hover: pt, place: true };
      try { $("chart").setPointerCapture(e.pointerId); } catch (err) {}
      return redraw();
    }
    return finish(draw.tool, [pt]);
  }
  const pd = draw.pending;
  if (!pd) {
    draw.pending = { type: draw.tool, points: [pt], hover: pt, downX: p.x, downY: p.y, fresh: true };
  } else if (pd.points.length + 1 < pointCount(pd.type)) {
    pd.points.push(pt); // Kanal/Position: nächster Punkt, die Zeichnung folgt weiter der Maus
    pd.hover = pt;
  } else {
    finish(pd.type, [...pd.points, pt]);
  }
  redraw();
}, true);

$("chart").addEventListener("pointermove", (e) => {
  const pd = draw.pending;
  if (!pd || !chart) return;
  const p = localXY(e);
  if (pd.place) { const sz = paneSize(); p.x = Math.min(sz.W, Math.max(0, p.x)); p.y = Math.min(sz.H, Math.max(0, p.y)); }
  const pt = fromXY(p.x, p.y, true);
  if (!pt) return;
  pd.hover = pt;
  if (pd.place) pd.points[0] = pt;
  redraw();
});

$("chart").addEventListener("pointerup", (e) => {
  const pd = draw.pending;
  if (pd && pd.place) return finish(pd.type, [pd.points[0]]);
  if (!pd || !pd.fresh) return;
  pd.fresh = false;
  // Gezogen statt geklickt → Zeichnung direkt am Loslassen beenden
  const p = localXY(e);
  if (Math.hypot(p.x - pd.downX, p.y - pd.downY) > 8) {
    const pt = fromXY(p.x, p.y, true);
    if (pt && pointCount(pd.type) > 2) { pd.points.push(pt); pd.hover = pt; redraw(); }
    else if (pt) finish(pd.type, [pd.points[0], pt]);
  }
});

$("chart").addEventListener("pointercancel", () => {
  if (draw.pending && draw.pending.place) { draw.pending = null; redraw(); }
});

// Vorhandene Zeichnung anklicken, verschieben oder an den Griffen ändern
const layer = $("drawLayer");
layer.addEventListener("pointerdown", (e) => {
  const g = e.target.closest("g[data-id]");
  if (!g || g.dataset.id === "_pending" || draw.tool !== "cursor") return;
  e.preventDefault();
  e.stopPropagation();
  const d = draw.items.find((x) => x.id === g.dataset.id);
  if (!d) return;
  const h = e.target.closest("[data-h]");
  const p = localXY(e);
  if (e.altKey && !h) {
    // ⌥/Alt + Ziehen: Kopie erzeugen und diese verschieben, das Original bleibt stehen (ein Rückgängig-Schritt)
    const c = cloneDrawing(d, false);
    draw.drag = { id: c.id, handle: null, startX: p.x, startY: p.y, orig: c.points.map(toXY), moved: false, cloned: true };
  } else {
    if (draw.sel !== d.id) select(d.id);
    draw.drag = { id: d.id, handle: h ? +h.dataset.h : null, startX: p.x, startY: p.y, orig: d.points.map(toXY), moved: false };
  }
  try { layer.setPointerCapture(e.pointerId); } catch (err) {}
});
layer.addEventListener("pointermove", (e) => {
  const dr = draw.drag;
  if (!dr) return;
  const d = draw.items.find((x) => x.id === dr.id);
  const p = localXY(e);
  const dx = p.x - dr.startX, dy = p.y - dr.startY;
  if (!dr.moved && Math.hypot(dx, dy) < 3) return;
  if (!dr.moved && !dr.cloned) remember(); // Stand vor dem Verschieben (beim Klonen schon gemerkt)
  dr.moved = true;
  if (dr.handle != null && d.points.length > 1) {
    const pt = fromXY(p.x, p.y, true);
    if (pt) d.points[dr.handle] = pt;
  } else {
    d.points = dr.orig.map((o, i) => fromXY(o.x + dx, o.y + dy, false) || d.points[i]);
  }
  redraw();
});
function endDrag() {
  if (draw.drag && draw.drag.moved) save();
  draw.drag = null;
}
layer.addEventListener("pointerup", endDrag);
layer.addEventListener("pointercancel", endDrag);
layer.addEventListener("dblclick", (e) => {
  const g = e.target.closest("g[data-id]");
  const d = g && draw.items.find((x) => x.id === g.dataset.id);
  if (d && d.type === "text") editText(d);
});

document.addEventListener("keydown", (e) => {
  if (!chart || $("view").hidden || e.target.closest("input, textarea, select")) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === "d" && draw.sel) {
    e.preventDefault(); // sonst Lesezeichen
    const sel = draw.items.find((x) => x.id === draw.sel);
    if (sel) cloneDrawing(sel, true);
    return;
  }
  if ((e.metaKey || e.ctrlKey) && (k === "z" || (e.ctrlKey && k === "y"))) {
    e.preventDefault();
    if (k === "y" || e.shiftKey) redoDraw(); else undoDraw();
    return;
  }
  if (e.metaKey || e.ctrlKey) return;
  if (e.key === "Escape") {
    if (draw.pending || draw.tool !== "cursor") setTool("cursor");
    else if (draw.sel) { draw.sel = null; renderProps(); redraw(); }
    return;
  }
  if ((e.key === "Delete" || e.key === "Backspace") && draw.sel) { e.preventDefault(); removeSelected(); return; }
  if (e.altKey) {
    const tool = { KeyT: "trend", KeyH: "hline", KeyV: "vline", KeyF: "fib" }[e.code];
    if (tool) { e.preventDefault(); setTool(tool); }
  }
});

