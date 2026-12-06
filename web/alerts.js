"use strict";
// Kursalarme: Glocke neben dem Stern (Formular + Alarme des Titels), gestrichelte Alarmlinien im Chart, Bereich
// „Kursalarme“ in den Einstellungen (Telegram verbinden, alle Alarme) und Alarm an einer Linie im Chart (draw.js).
// Arten: "price" (Kurs erreicht), "move" (Tagesbewegung ab x %), "line" (Kurs durchbricht Trendlinie/Strahl).
// Der Server prüft jede Minute und meldet per Telegram; Kurse der Alarme sind in Originalwährung des Titels.

const alertState = { list: [], tg: null, loaded: false, linkPoll: null };
let alertLines = [];
const ALERT_COLOR = "#f5a623";

const alertsOf = (sym) => alertState.list.filter((a) => a.symbol === sym);
const dirWord = (d) => (d === "above" ? L("steigt auf", "rises to") : L("fällt auf", "falls to"));
const alertPrice = (a) => `${price(a.price)}${a.currency ? " " + esc(a.currency) : ""}`;
const fmtWhen = (t) => new Date(t * 1000).toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// Neuer Stand vom Server. Seit dem letzten Stand ausgelöste Alarme auch in der App melden (Telegram kommt zusätzlich) –
// egal, ob der Stand vom Takt oder als Antwort auf eine eigene Änderung kommt.
function setAlerts(list) {
  const before = new Map(alertState.list.map((a) => [a.id, a.active]));
  alertState.list = list;
  const fired = alertState.loaded ? list.filter((a) => !a.active && before.get(a.id) === true) : [];
  alertState.loaded = true;
  alertsChanged();
  return fired;
}
const kindOf = (a) => a.kind || "price";
const lineName = (a) => (a.line?.type === "ray" ? L("Strahl", "Ray") : L("Trendlinie", "Trend line"));
// Kurzbeschreibung eines Alarms (ohne Symbol); html=false für Toasts
function alertDesc(a, html = true) {
  const arrow = a.dir === "above" ? "↑" : "↓", px = html ? alertPrice(a) : price(a.price);
  if (kindOf(a) === "move") return `${arrow} ${a.dir === "above" ? "+" : "−"}${(+a.pct).toLocaleString(LOCALE, { maximumFractionDigits: 2 })} % ${L("heute", "today")}`;
  if (kindOf(a) === "line") return `${lineName(a)} ${arrow} ${px}`;
  return `${arrow} ${px}`;
}
const firedText = (fired) => fired.map((a) => `🔔 ${dsym(a.symbol)} ${kindOf(a) === "price" ? `${dirWord(a.dir)} ${price(a.price)}` : alertDesc(a, false)}`).join(" · ");

async function loadAlerts() {
  try {
    const fired = setAlerts((await api("api/alerts")).alerts);
    if (fired.length) toast(firedText(fired));
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
}

function alertsChanged() {
  renderAlertBell();
  drawAlertLines();
  emit("alerts"); // Linien mit Alarm sind im Chart markiert (draw.js)
  if ($("alertBody")) renderAlertSection();
}

async function alertAction(body, okMsg) {
  try {
    const fired = setAlerts((await api("api/alerts", body)).alerts);
    const msg = [okMsg, fired.length ? firedText(fired) : ""].filter(Boolean).join(" · ");
    if (msg) toast(msg);
    return true;
  } catch (e) { toast(e.message); return false; }
}

// ---------- Glocke im Kopf der Detailansicht

on("symbol", () => renderAlertBell());
on("series", () => drawAlertLines());
function renderAlertBell() {
  const b = $("vAlert");
  if (!b || !state.current) return;
  const n = alertsOf(state.current.symbol).filter((a) => a.active).length;
  b.classList.toggle("on", n > 0);
  b.dataset.n = n || "";
  b.title = n ? L(`${n} aktive${n === 1 ? "r" : ""} Kursalarm${n === 1 ? "" : "e"} – verwalten`, `${n} active price alert${n === 1 ? "" : "s"} – manage`)
    : L("Kursalarm anlegen", "Add price alert");
  b.setAttribute("aria-label", b.title);
}

$("vAlert").addEventListener("click", (e) => { e.stopPropagation(); openAlertForm($("vAlert")); });

// Formular: Ziel-Kurs (vorbelegt mit aktuellem Kurs bzw. dem Kurs einer Linie), Richtung ergibt sich daraus –
// oder Tagesbewegung: steigt/fällt heute um mindestens x %
async function quoteNow(cur) {
  let q = null;
  try { q = (await api("api/quotes?symbols=" + encodeURIComponent(cur.symbol))).quotes[0]; } catch (e) {}
  return { now: q && q.price != null ? q.price : null, ccy: (q && q.currency) || "" };
}
function loadingMenu(anchor) {
  const m = $("menu");
  m.innerHTML = `<div class="menu-head">${L("Kurs wird geladen …", "Loading price …")}</div>`;
  m.onclick = null;
  placeMenu(anchor);
}
const tgHint = () => alertState.tg && !alertState.tg.linked ? `<p class="muted small">${alertState.tg.configured
  ? L("Telegram ist noch nicht verbunden – Alarme erscheinen nur in der App. Verbinden: ☰ → Kursalarme.", "Telegram is not connected yet – alerts only show in the app. Connect: ☰ → Price alerts.")
  : L("Telegram ist auf dem Server nicht eingerichtet – Alarme erscheinen nur in der App.", "Telegram is not set up on the server – alerts only show in the app.")}</p>` : "";
const alertListHtml = (items) => items.length
  ? `<hr><div class="menu-head">${L("Alarme für diesen Titel", "Alerts for this symbol")}</div>${items.map(alertRowHtml).join("")}` : "";

async function openAlertForm(anchor, preset) {
  const cur = state.current;
  if (!cur) return;
  loadingMenu(anchor);
  const { now, ccy } = await quoteNow(cur);
  if (state.current !== cur || $("menu").hidden) return;
  const m = $("menu");
  const start = preset ?? now ?? "";
  const step = now == null ? "any" : Math.pow(10, -decimals(now, cur.type));
  m.innerHTML = `<form id="alertForm" class="alert-form">
      <strong>🔔 ${L("Kursalarm", "Price alert")} · ${esc(dsym(cur.symbol))}</strong>
      <span class="muted small">${now == null ? L("Aktueller Kurs unbekannt", "Current price unknown") : `${L("Aktuell", "Now")} ${price(now, cur.type)} ${esc(ccy)}`}</span>
      <label>${L("Alarm bei", "Alert on")}
        <select name="kind">
          <option value="price">${L("Kurs erreicht …", "Price reaches …")}</option>
          <option value="move">${L("Tagesbewegung in %", "Daily move in %")}</option>
        </select></label>
      <label data-k="price">${L("Alarm, wenn der Kurs …", "Alert when the price …")}
        <span class="alert-dir" id="alertDir"></span>
        <input name="price" type="number" inputmode="decimal" min="0" step="${step}" value="${start === "" ? "" : +(+start).toFixed(decimals(+start || 1, cur.type))}"></label>
      <label data-k="move" hidden>${L("Alarm, wenn der Kurs heute …", "Alert when today the price …")}
        <select name="dir"><option value="above">${L("steigt um mindestens", "rises by at least")}</option><option value="below">${L("fällt um mindestens", "falls by at least")}</option></select></label>
      <label data-k="move" hidden>${L("Prozent", "Percent")}<input name="pct" type="number" inputmode="decimal" min="0" step="any" value="5"></label>
      <label>${L("Notiz (optional)", "Note (optional)")}<input name="note" maxlength="120" autocomplete="off" placeholder="${L("z. B. Nachkaufen", "e.g. buy more")}"></label>
      <button class="ok" type="submit">${L("Alarm anlegen", "Add alert")}</button>
      ${tgHint()}
    </form>
    ${alertListHtml(alertsOf(cur.symbol))}`;
  const form = $("alertForm"), inp = form.elements.price;
  const syncDir = () => {
    const v = parseFloat(inp.value);
    $("alertDir").textContent = now == null || !isFinite(v) ? "" : v >= now ? `↑ ${dirWord("above")}` : `↓ ${dirWord("below")}`;
  };
  const syncKind = () => {
    const k = form.elements.kind.value;
    form.querySelectorAll("[data-k]").forEach((el) => (el.hidden = el.dataset.k !== k));
    inp.required = k === "price";
    form.elements.pct.required = k === "move";
  };
  inp.addEventListener("input", syncDir);
  form.elements.kind.addEventListener("change", () => { syncKind(); (form.elements.kind.value === "move" ? form.elements.pct : inp).focus(); });
  syncDir();
  syncKind();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const note = form.elements.note.value, name = dname(cur.name) || cur.symbol;
    let ok;
    if (form.elements.kind.value === "move") {
      const a = { kind: "move", dir: form.elements.dir.value, pct: parseFloat(form.elements.pct.value) };
      ok = await alertAction({ action: "add", symbol: cur.symbol, name, currency: ccy, note, ...a },
        L(`Alarm: ${dsym(cur.symbol)} `, `Alert: ${dsym(cur.symbol)} `) + alertDesc(a, false));
    } else {
      const v = parseFloat(inp.value);
      ok = await alertAction({ action: "add", symbol: cur.symbol, name, price: v, currency: ccy, note,
        ...(now == null ? {} : { dir: v >= now ? "above" : "below" }) },
      L(`Alarm: ${dsym(cur.symbol)} ${v >= (now ?? v) ? dirWord("above") : dirWord("below")} ${price(v, cur.type)}`, `Alert: ${dsym(cur.symbol)} ${v >= (now ?? v) ? dirWord("above") : dirWord("below")} ${price(v, cur.type)}`));
    }
    if (ok) closeMenu();
  };
  m.onclick = (e) => alertRowClick(e, () => openAlertForm(anchor, preset));
  placeMenu(anchor);
  inp.focus();
  inp.select();
}

// Alarm an einer Trendlinie oder einem Strahl: löst aus, wenn der Kurs die (verlängerte) Linie durchbricht.
// Der Server rechnet den Wert der Linie jede Minute an der letzten Kerze des aktuellen Zeitrahmens nach.
async function openLineAlertForm(anchor, d) {
  const cur = state.current;
  if (!cur) return;
  const level = lineLevelNow(d); // draw.js, Originalwährung
  if (level == null || !(level > 0)) return toast(L("Für diese Linie ist kein Alarm möglich (senkrecht oder nach links)", "No alert possible for this line (vertical or pointing left)"));
  loadingMenu(anchor);
  const { now, ccy } = await quoteNow(cur);
  if (state.current !== cur || $("menu").hidden) return;
  const m = $("menu"), what = d.type === "ray" ? L("den Strahl", "the ray") : L("die Trendlinie", "the trend line");
  const dir = now == null ? "" : level >= now ? L("nach oben", "upwards") : L("nach unten", "downwards");
  m.innerHTML = `<form id="alertForm" class="alert-form">
      <strong>🔔 ${L("Alarm an Linie", "Line alert")} · ${esc(dsym(cur.symbol))}</strong>
      <span class="muted small">${L("Linie aktuell bei", "Line now at")} <b>${price(level, cur.type)} ${esc(ccy)}</b>${now == null ? "" : ` · ${L("Kurs", "price")} ${price(now, cur.type)}`}</span>
      <span>${L(`Alarm, wenn der Kurs ${what} ${dir} durchbricht.`, `Alert when the price breaks ${what} ${dir}.`)}</span>
      <label>${L("Notiz (optional)", "Note (optional)")}<input name="note" maxlength="120" autocomplete="off" placeholder="${L("z. B. Ausbruch", "e.g. breakout")}"></label>
      <button class="ok" type="submit">${L("Alarm anlegen", "Add alert")}</button>
      <p class="muted small">${L(`Die Linie zählt weiter nach rechts, auch über ihr Ende hinaus. Gerechnet wird wie im Chart (Zeitrahmen ${esc(state.tf)}${state.log ? ", logarithmisch" : ""}); verschiebst du die Linie, zieht der Alarm mit.`,
        `The line keeps going to the right, past its end too. It is computed like the chart (${esc(state.tf)} timeframe${state.log ? ", logarithmic" : ""}); moving the line moves the alert.`)}</p>
      ${tgHint()}
    </form>
    ${alertListHtml(alertsOf(cur.symbol))}`;
  const form = $("alertForm");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const line = { drawing: d.id, type: d.type, tf: state.tf, log: !!state.log, points: d.points.map((p) => ({ t: p.t, p: p.p })) };
    const ok = await alertAction({ action: "add", kind: "line", symbol: cur.symbol, name: dname(cur.name) || cur.symbol, currency: ccy,
      note: form.elements.note.value, line }, L(`Alarm an ${what} angelegt`, `Alert on ${what} added`));
    if (ok) closeMenu();
  };
  m.onclick = (e) => alertRowClick(e, () => openLineAlertForm(anchor, d));
  placeMenu(anchor);
}

function alertRowHtml(a) {
  const status = a.active ? `<span class="muted small">${L("aktiv", "active")}</span>`
    : `<span class="small hit">${L("ausgelöst", "triggered")} ${fmtWhen(a.triggered)}${a.hit != null ? ` ${L("bei", "at")} ${price(a.hit)}` : ""}</span>`;
  return `<div class="alert-row${a.active ? "" : " done"}" data-aid="${esc(a.id)}">
      <span class="alert-what" data-aopen="${esc(a.symbol)}"><b>${esc(dsym(a.symbol))}</b> ${alertDesc(a)}
        ${a.note ? `<span class="muted small">· ${esc(a.note)}</span>` : ""}<br>${status}</span>
      ${a.active ? "" : `<button type="button" class="btn small" data-aact="rearm" title="${L("Wieder scharf schalten", "Re-arm")}">↻</button>`}
      <button type="button" class="btn small danger" data-aact="remove" title="${L("Alarm löschen", "Delete alert")}">✕</button>
    </div>`;
}

async function alertRowClick(e, after) {
  const b = e.target.closest("[data-aact]");
  if (!b) return false;
  e.stopPropagation();
  const id = b.closest("[data-aid]").dataset.aid;
  if (await alertAction({ action: b.dataset.aact, id }, b.dataset.aact === "rearm" ? L("Alarm wieder aktiv", "Alert re-armed") : L("Alarm gelöscht", "Alert deleted"))) after?.();
  return true;
}

// ---------- Linien im Chart (nach jedem buildSeries neu, da die Reihe dann neu ist)

function drawAlertLines() {
  for (const l of alertLines) { try { mainSeries?.removePriceLine(l); } catch (e) {} }
  alertLines = [];
  if (!mainSeries || !state.current) return;
  // Euro-Ansicht: Alarme sind in Originalwährung → mit dem Wechselkurs der letzten Kerze umrechnen
  const fx = chartData?.fx ? lastCandles[lastCandles.length - 1]?.fx || 1 : 1;
  for (const a of alertsOf(state.current.symbol)) {
    if (!a.active || kindOf(a) !== "price") continue; // Linien-Alarme markiert draw.js an der Linie selbst
    alertLines.push(mainSeries.createPriceLine({ price: a.price * fx, color: ALERT_COLOR, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "🔔" }));
  }
}

// ---------- Einstellungen: Telegram und alle Alarme

function alertsSectionHtml() {
  return `<section class="set-sec">
      <h3>${L("Kursalarme", "Price alerts")}</h3>
      <div id="alertBody"><p>${L("Lade …", "Loading …")}</p></div>
    </section>`;
}

async function renderAlertSection(refreshTg) {
  const el = $("alertBody");
  if (!el) return;
  if (!alertState.tg || refreshTg) {
    try { alertState.tg = await api("api/telegram"); } catch (e) { alertState.tg = null; }
    if (!$("alertBody")) return;
  }
  const tg = alertState.tg;
  let tgHtml;
  if (!tg) tgHtml = `<p class="down">${L("Status von Telegram nicht abrufbar.", "Could not load Telegram status.")}</p>`;
  else if (!tg.configured) tgHtml = `<p>${L("Telegram ist auf dem Server nicht eingerichtet – ausgelöste Alarme erscheinen nur in der App.", "Telegram is not set up on the server – triggered alerts only show in the app.")}</p>`;
  else if (tg.linked) {
    tgHtml = `<div class="set-row"><span>✅ ${L("Telegram verbunden", "Telegram connected")}${tg.chatName ? ` (${esc(tg.chatName)})` : ""}</span>
        <span class="set-btns"><button type="button" class="btn small" data-tg="test">${L("Testnachricht", "Test message")}</button>
        <button type="button" class="btn small" data-tg="unlink">${L("Trennen", "Disconnect")}</button></span></div>`;
  } else {
    tgHtml = `<p>${L(`Ausgelöste Alarme schickt der Bot @${esc(tg.bot || "?")} per Telegram. Verbinde dazu einmal dein Konto:`, `The bot @${esc(tg.bot || "?")} sends triggered alerts via Telegram. Connect your account once:`)}</p>
      <div class="set-btns" id="tgLink"><button type="button" class="btn primary" data-tg="link">${L("Mit Telegram verbinden", "Connect Telegram")}</button></div>`;
  }
  const list = [...alertState.list].sort((a, b) => (b.active - a.active) || dsym(a.symbol).localeCompare(dsym(b.symbol)));
  el.innerHTML = tgHtml + (list.length
    ? `<div class="alert-list">${list.map(alertRowHtml).join("")}</div>`
    : `<p>${L("Noch keine Alarme. Anlegen über die Glocke 🔔 neben dem Stern eines Titels oder an einer Linie im Chart (horizontal, Trendlinie, Strahl).", "No alerts yet. Add one with the bell 🔔 next to a symbol’s star or on a line in the chart (horizontal, trend line, ray).")}</p>`);
}

$("drawerBody").addEventListener("click", async (e) => {
  if (!e.target.closest("#alertBody")) return;
  if (await alertRowClick(e)) return;
  const open = e.target.closest("[data-aopen]");
  if (open) {
    const sym = open.dataset.aopen, a = alertState.list.find((x) => x.symbol === sym);
    closeDrawer();
    return openSymbol(favOf(sym) || { symbol: sym, name: a?.name || sym });
  }
  const t = e.target.closest("[data-tg]")?.dataset.tg;
  if (!t) return;
  try {
    const r = await api("api/telegram", { action: t });
    if (t === "link") {
      // Link anzeigen statt Fenster öffnen (Pop-up-Sperre nach await); danach auf die Verbindung warten
      $("tgLink").innerHTML = `<a class="btn primary" href="${esc(r.url)}" target="_blank" rel="noopener">${L("Telegram öffnen", "Open Telegram")}</a>
        <span class="muted small">${L("… und dort auf „Starten“ tippen. Der Link gilt 15 Minuten.", "… then tap “Start” there. The link is valid for 15 minutes.")}</span>`;
      waitForTelegram(r.expires);
      return;
    }
    alertState.tg = r;
    if (t === "test") toast(L("Testnachricht gesendet", "Test message sent"));
    if (t === "unlink") toast(L("Telegram getrennt", "Telegram disconnected"));
    renderAlertSection();
  } catch (err) { toast(err.message); }
});

function waitForTelegram(expires) {
  clearInterval(alertState.linkPoll);
  alertState.linkPoll = setInterval(async () => {
    if (!$("alertBody") || Date.now() / 1000 > expires) return clearInterval(alertState.linkPoll);
    try {
      const st = await api("api/telegram");
      if (st.linked) {
        clearInterval(alertState.linkPoll);
        alertState.tg = st;
        toast(L("Telegram verbunden ✅", "Telegram connected ✅"));
        renderAlertSection();
      }
    } catch (e) {}
  }, 3000);
}

// Nach dem Login: Alarme und Telegram-Status laden, danach jede Minute abgleichen (zeigt ausgelöste Alarme an)
async function startAlerts() {
  try { alertState.tg = await api("api/telegram"); } catch (e) {}
  await loadAlerts();
  setInterval(() => { if (!document.hidden) loadAlerts(); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadAlerts(); });
}
