"use strict";
// Zeichenwerkzeuge (Teil 2 von 3, siehe draw.js): jede Zeichnung als SVG aus Zeit/Kurs berechnen; render() malt alle
// Zeichnungen, loop() folgt dem Chart beim Zoomen und Verschieben.

// ---------------------------------------------------------------- Zeichnen

const fmtP = (p) => price(p, state.current?.type);
function hexA(hex, a) { return hex + Math.round(a * 255).toString(16).padStart(2, "0"); }
function duration(sec) {
  sec = Math.abs(sec);
  const d = Math.floor(sec / 86400);
  if (d >= 365) return num(d / 365, 1) + L(" J", " y");
  if (d >= 1) return d + L(" T", " d");
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} ${L("Std", "h")} ${m} ${L("Min", "min")}` : `${m} ${L("Min", "min")}`;
}
function seg(x1, y1, x2, y2, color, extra = "") {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.6" ${extra}/>` +
    `<line class="hit" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="12"/>`;
}
function label(x, y, text, color, anchor = "start", bg = null) {
  const w = text.length * 6.6 + 10;
  const rx = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
  return (bg ? `<rect x="${rx}" y="${y - 10}" width="${w}" height="18" rx="3" fill="${bg}"/>` : "") +
    `<text x="${rx + 5}" y="${y + 3}" fill="${color}" class="lbl"${bg ? "" : ` stroke="${cssVar("--panel")}" stroke-width="3" paint-order="stroke"`}>${esc(text)}</text>`;
}

function shapeSvg(d, sz, selected) {
  const c = d.color;
  const pts = d.points.map(toXY);
  if (pts.some((p) => !isFinite(p.x) && !isFinite(p.y))) return "";
  const [a, b] = pts;
  let s = "", hs = null; // hs: Griffe, falls nicht einfach die Punkte selbst
  const panel = cssVar("--panel");
  switch (d.type) {
    case "trend":
      s = seg(a.x, a.y, b.x, b.y, c);
      // Mit Alarm: gestrichelt nach rechts verlängert – so weit zählt die Linie für den Alarm
      if (lineAlert(d.id) && b.x !== a.x) {
        const [l, r] = a.x < b.x ? [a, b] : [b, a], k = (sz.W + 10 - r.x) / (r.x - l.x);
        if (k > 0) s += `<line x1="${r.x}" y1="${r.y}" x2="${sz.W + 10}" y2="${r.y + (r.y - l.y) * k}" stroke="${c}" stroke-width="1.2" stroke-dasharray="5 4" opacity=".8"/>`;
      }
      break;
    case "ray": {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, k = (sz.W + sz.H) * 3 / len;
      s = seg(a.x, a.y, a.x + dx * k, a.y + dy * k, c);
      break;
    }
    case "channel": {
      // Dritter Punkt legt die Parallele fest: senkrechter Abstand (in Pixeln) zur Grundlinie a–b an seiner Stelle
      const c3 = pts[2], dy = c3 && b.x !== a.x ? c3.y - (a.y + (b.y - a.y) * (c3.x - a.x) / (b.x - a.x)) : 0;
      s = `<polygon class="hitfill" points="${a.x},${a.y} ${b.x},${b.y} ${b.x},${b.y + dy} ${a.x},${a.y + dy}" fill="${hexA(c, 0.1)}"/>` +
        seg(a.x, a.y, b.x, b.y, c) + seg(a.x, a.y + dy, b.x, b.y + dy, c) +
        `<line x1="${a.x}" y1="${a.y + dy / 2}" x2="${b.x}" y2="${b.y + dy / 2}" stroke="${c}" stroke-width="1" stroke-dasharray="4 4" opacity=".7"/>`;
      hs = [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + dy }];
      break;
    }
    case "position": {
      // Einstieg (a), Ziel (b, zugleich rechter Rand), Stop (dritter Punkt; nur sein Kurs zählt)
      const [pe, pt, ps] = d.points.map((q) => q.p), long = pt >= pe, stop = pts[2];
      const x = Math.min(a.x, b.x), w = Math.max(Math.abs(b.x - a.x), 1), mid = x + w / 2;
      const up = cssVar("--up"), down = cssVar("--down");
      s = `<rect class="hitfill" x="${x}" y="${Math.min(a.y, b.y)}" width="${w}" height="${Math.abs(b.y - a.y)}" fill="${hexA(up, 0.18)}"/>`;
      if (stop) s += `<rect class="hitfill" x="${x}" y="${Math.min(a.y, stop.y)}" width="${w}" height="${Math.abs(stop.y - a.y)}" fill="${hexA(down, 0.18)}"/>`;
      s += seg(x, a.y, x + w, a.y, c);
      const off = (y) => (y < a.y ? y - 14 : y + 14);
      s += label(mid, off(b.y), `${L("Ziel", "Target")} ${fmtP(dispP(d.points[1]))} (${pct((pt / pe - 1) * 100)})`, "#fff", "middle", up);
      if (stop) {
        const risk = Math.abs(pe - ps), crv = risk ? Math.abs(pt - pe) / risk : null;
        s += label(mid, off(stop.y), `Stop ${fmtP(dispP(d.points[2]))} (${pct((ps / pe - 1) * 100)})`, "#fff", "middle", down);
        s += label(mid, a.y, `${long ? "Long" : "Short"}${crv != null ? ` · ${L("CRV", "R/R")} ${num(crv, 2)}` : ""}`, "#fff", "middle", c);
      }
      hs = [a, b, { x: b.x, y: stop ? stop.y : a.y }];
      break;
    }
    case "hline":
      s = seg(-10, a.y, sz.W + 10, a.y, c) +
        `<g class="axis-lbl">${label(sz.W + 1, a.y, fmtP(dispP(d.points[0])), "#fff", "start", c)}</g>`;
      break;
    case "vline": {
      const dt = new Date(d.points[0].t * 1000);
      const txt = chartData.intraday ? dt.toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
        : dt.toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "2-digit" });
      s = seg(a.x, -10, a.x, sz.H + 10, c) + `<g class="axis-lbl">${label(a.x, sz.H + 12, txt, "#fff", "middle", c)}</g>`;
      break;
    }
    case "rect": {
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      s = `<rect class="hitfill" x="${x}" y="${y}" width="${w}" height="${h}" fill="${hexA(c, 0.12)}" stroke="${c}" stroke-width="1.4"/>`;
      break;
    }
    case "fib": {
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
      const [p1, p2] = d.points.map(dispP);
      s = `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${c}" stroke-width="1" stroke-dasharray="4 4" opacity=".6"/>`;
      let prevY = null;
      for (const lv of FIB_LEVELS) {
        const p = p2 - (p2 - p1) * lv, y = mainSeries.priceToCoordinate(p);
        if (y == null) continue;
        if (prevY != null) s += `<rect class="hitfill" x="${x1}" y="${Math.min(y, prevY)}" width="${x2 - x1}" height="${Math.abs(y - prevY)}" fill="${hexA(c, lv === 0.618 || lv === 0.5 ? 0.13 : 0.07)}"/>`;
        s += seg(x1, y, x2, y, c, lv === 0 || lv === 1 ? "" : 'opacity=".85"');
        s += label(x1 - 4, y, `${lv.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} (${fmtP(p)})`, c, "end");
        prevY = y;
      }
      break;
    }
    case "measure": {
      const [p1, p2] = d.points.map(dispP);
      const up = p2 >= p1, col = up ? cssVar("--up") : cssVar("--down");
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      const bars = Math.round(timeToLogical(d.points[1].t) - timeToLogical(d.points[0].t));
      const txt1 = `${up ? "+" : "−"}${fmtP(Math.abs(p2 - p1))} (${pct((p2 / p1 - 1) * 100)})`;
      const txt2 = `${Math.abs(bars)} ${L("Kerzen", "bars")} · ${duration(d.points[1].t - d.points[0].t)}`;
      const ly = up ? y - 34 : y + h + 12;
      s = `<rect class="hitfill" x="${x}" y="${y}" width="${w}" height="${h}" fill="${hexA(col, 0.16)}"/>` +
        `<line x1="${x + w / 2}" y1="${a.y}" x2="${x + w / 2}" y2="${b.y}" stroke="${col}" stroke-width="1.4"/>` +
        `<line x1="${a.x}" y1="${y + h / 2}" x2="${b.x}" y2="${y + h / 2}" stroke="${col}" stroke-width="1.4"/>` +
        `<rect x="${x + w / 2 - 80}" y="${ly}" width="160" height="38" rx="4" fill="${col}"/>` +
        `<text x="${x + w / 2}" y="${ly + 15}" fill="#fff" class="lbl" text-anchor="middle">${esc(txt1)}</text>` +
        `<text x="${x + w / 2}" y="${ly + 30}" fill="#fff" class="lbl" text-anchor="middle">${esc(txt2)}</text>`;
      break;
    }
    case "text":
      s = `<text class="hitfill dtext" x="${a.x}" y="${a.y}" fill="${c}" stroke="${panel}" stroke-width="3" paint-order="stroke">${esc(d.text || "Text")}</text>`;
      break;
  }
  if ((d.type === "trend" || d.type === "ray") && lineAlert(d.id) && b.x !== a.x) {
    // Glocke dort, wo die Linie den rechten Rand erreicht
    const x = sz.W - 14, y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
    if (isFinite(y) && y > 8 && y < sz.H - 4) s += `<text x="${x}" y="${y - 6}" class="lbl" text-anchor="middle">🔔</text>`;
  }
  if (selected) {
    hs = hs || (d.type === "hline" ? [{ x: Math.min(sz.W - 20, Math.max(20, a.x)), y: a.y }]
      : d.type === "vline" ? [{ x: a.x, y: sz.H / 2 }] : pts);
    s += hs.map((p, i) => `<circle class="handle" data-h="${i}" cx="${p.x}" cy="${p.y}" r="5" fill="${panel}" stroke="${c}" stroke-width="2"/>`).join("");
  }
  return `<g data-id="${esc(d.id)}"${selected ? ' class="sel"' : ""}>${s}</g>`;
}

function render() {
  const svg = $("drawLayer");
  if (!chart || !mainSeries || !lastCandles.length || !chartData) { svg.innerHTML = ""; return; }
  const sz = paneSize();
  svg.setAttribute("viewBox", `0 0 ${sz.FW} ${sz.FH}`);
  let body = "";
  if (!draw.hidden) for (const d of draw.items) body += shapeSvg(d, sz, d.id === draw.sel);
  const pd = draw.pending;
  if (pd && pd.hover) body += shapeSvg({ id: "_pending", type: pd.type, color: draw.color, points: [...pd.points, pd.hover] }, sz, false);
  svg.innerHTML = `<defs><clipPath id="paneClip"><rect x="0" y="0" width="${sz.W}" height="${sz.H}"/></clipPath></defs>` +
    `<g clip-path="url(#paneClip)">${body}</g><g class="axis-out"></g>`;
  // Achsenbeschriftungen (Preis bei horizontalen, Datum bei vertikalen Linien) gehören auf die Achsen, also aus dem Clip heraus
  const out = svg.lastElementChild;
  svg.querySelectorAll("g[clip-path] .axis-lbl").forEach((g) => out.appendChild(g));
}

function loop() {
  requestAnimationFrame(loop);
  if (!chart || !mainSeries || !lastCandles.length || $("view").hidden) return;
  const r = chart.timeScale().getVisibleLogicalRange();
  const last = lastCandles[lastCandles.length - 1].close;
  const sig = [r && r.from, r && r.to, mainSeries.priceToCoordinate(last), mainSeries.priceToCoordinate(last * 1.1),
    $("chart").clientWidth, $("chart").clientHeight, draw.version, lastCandles.length, draw.hidden].join("|");
  if (sig !== draw.sig) { draw.sig = sig; render(); }
}
// Sofort (gebündelt) neu zeichnen; die Schleife oben fängt zusätzlich Änderungen der Preisachse ab,
// für die Lightweight Charts kein Ereignis anbietet.
on("theme", () => redraw()); // Zeichnungen nutzen die Farben des Designs
on("alerts", () => redraw());
function redraw() {
  draw.version++;
  if (draw.queued) return;
  draw.queued = true;
  queueMicrotask(() => { draw.queued = false; render(); });
}

