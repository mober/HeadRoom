"use strict";
// Daten aus dem Crypto-Dashboard (/api/crypto, headroom/cryptodash.py): in der Detailansicht eines Coins der Bereich
// „Crypto-Lage“ (Stimmungs-Score mit Signalen für BTC/ETH/SOL, Liquidationen 24 h, Fear & Greed) und eine Zeile in der
// Marktampel. Läuft das Dashboard nicht (z. B. lokal), bleibt alles ausgeblendet. Alle 5 Min., letzter Stand sofort.

const cx = { data: store.get("cryptoSnap", null), timer: null };
const CX_FG = { "Extreme Fear": L("Extreme Angst", "Extreme fear"), Fear: L("Angst", "Fear"), Neutral: "Neutral",
  Greed: L("Gier", "Greed"), "Extreme Greed": L("Extreme Gier", "Extreme greed") };
const cxOk = () => !!cx.data?.available;
const usdShort = (v) => (v == null ? "–" : v.toLocaleString(LOCALE, { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }));
const fgText = (fg) => (fg ? `${fg.value} – ${CX_FG[fg.label] || fg.label}` : "–");

async function loadCrypto() {
  try {
    cx.data = await api("api/crypto");
    store.set("cryptoSnap", cx.data);
  } catch (e) { /* letzter Stand bleibt */ }
  renderCryptoPanel();
}
function startCrypto() {
  renderCryptoPanel();
  loadCrypto();
  clearInterval(cx.timer);
  cx.timer = setInterval(() => { if (!document.hidden) loadCrypto(); }, 5 * 60_000);
}

// Yahoo-Symbol → Kürzel im Dashboard (wie coin_of in cryptodash.py): BTC-USD → BTC, HYPE32196-USD → HYPE
const cxCoin = (sym) => String(sym || "").split("-")[0].toUpperCase().replace(/(?<=[A-Z])\d{3,}$/, "");
const isCryptoItem = (it) => !!it && (it.cls === "Crypto" || it.type === "CRYPTOCURRENCY" || chartData?.type === "CRYPTOCURRENCY"
  || /^[A-Z0-9]+-(USD|EUR|USDT|USDC|GBP|BTC|ETH)$/i.test(it.symbol || ""));

// Anteil Long/Short als Balken mit Beschriftung (Long = Käufer, die zwangsverkauft wurden)
function liqBar(x) {
  if (!x || !x.total) return "";
  const lp = x.long / x.total * 100;
  return `<div class="cx-bar" role="img" aria-label="${num(lp, 0)} % Long, ${num(100 - lp, 0)} % Short"><span class="cx-long" style="width:${lp}%"></span><span class="cx-short"></span></div>
    <div class="small"><span class="down">${num(lp, 0)}${L(" %", "%")} Long</span> · <span class="up">${num(100 - lp, 0)}${L(" %", "%")} Short</span></div>`;
}

on("symbol", () => renderCryptoPanel());
function renderCryptoPanel() {
  const el = $("cx"), cur = state.current;
  if (!el) return;
  if (!cur || !cxOk() || !isCryptoItem(cur)) { el.hidden = true; return; }
  const coin = cxCoin(cur.symbol), s = cx.data.sentiment, lq = cx.data.liq;
  const sc = s?.coins?.[coin], lc = lq?.coins?.[coin], all = lq?.totals?.["24h"];
  const tile = (k, v, sub) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="small muted">${sub}</div>` : ""}</div>`;
  const tiles = [];
  if (sc) tiles.push(tile(L("Stimmung", "Sentiment"),
    `${sc.score > 0 ? "+" : sc.score < 0 ? "−" : "±"}${Math.abs(sc.score)}`,
    `${esc(sc.situation?.title || "")}<br>${L("Skala −100 Angst … +100 Gier", "Scale −100 fear … +100 greed")}`));
  if (s?.fearGreed) tiles.push(tile("Fear & Greed", fgText(s.fearGreed),
    `${L("gestern", "yesterday")} ${s.fearGreed.yesterday ?? "–"} · ${L("vor 1 Woche", "1 week ago")} ${s.fearGreed.week_ago ?? "–"}`));
  if (lq) tiles.push(lc
    ? tile(`${L("Liquidationen 24 h", "Liquidations 24h")} ${esc(coin)}`, usdShort(lc.total), liqBar(lc) +
      (all?.total ? `<div class="small muted">${num(lc.total / all.total * 100, 1)}${L(" % aller Liquidationen", "% of all liquidations")} · ${lc.count.toLocaleString(LOCALE)}×</div>` : ""))
    : tile(`${L("Liquidationen 24 h", "Liquidations 24h")} ${esc(coin)}`, "–", L("keine unter den 100 größten Coins", "not among the top 100 coins")));
  if (all) tiles.push(tile(L("Liquidationen 24 h gesamt", "Liquidations 24h, all coins"), usdShort(all.total), liqBar(all)));
  if (s?.btcDominance != null) tiles.push(tile(L("BTC-Dominanz", "BTC dominance"), num(s.btcDominance, 1) + L(" %", "%"), L("Anteil von Bitcoin am Crypto-Markt", "Bitcoin's share of the crypto market")));

  const sit = sc?.situation || {};
  const signals = sc ? `<div class="cx-sit">
      ${sit.summary ? `<p>${esc(sit.summary)}</p>` : ""}
      ${sit.action ? `<p><b>${esc(sit.action)}</b>${sit.action_text ? ": " + esc(sit.action_text) : ""}</p>` : ""}
      <table class="cx-sig" aria-label="${L("Signale", "Signals")}"><thead><tr><th>${L("Signal", "Signal")}</th><th class="cx-axis"><span>${L("Angst", "Fear")}</span><span>${L("Gier", "Greed")}</span></th></tr></thead><tbody>
      ${sc.signals.map((g) => {
        const p = Math.max(-100, Math.min(100, g.points || 0));
        return `<tr><td>${esc(g.name)}${g.reason ? `<div class="muted small">${esc(g.reason)}</div>` : ""}</td>
          <td class="cx-pts"><span class="cx-mid"></span><span class="cx-p" style="${p < 0 ? `right:50%;width:${p / -2}%` : `left:50%;width:${p / 2}%`}"></span></td></tr>`;
      }).join("")}</tbody></table></div>` : "";
  const t = cx.data.fetched_at ? new Date(cx.data.fetched_at * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : "";
  el.innerHTML = `<h3 class="facts-h">${L("Crypto-Lage", "Crypto situation")} <span class="muted small">· ${L("aus dem Crypto-Dashboard", "from the crypto dashboard")}${t ? ", " + L("Stand", "as of") + " " + t : ""}</span></h3>
    <div class="stats">${tiles.join("")}</div>${signals}`;
  el.hidden = false;
}

// Eine Zeile für die Marktampel (regime.js)
function cryptoRegimeLine() {
  if (!cxOk()) return "";
  const fg = cx.data.sentiment?.fearGreed, all = cx.data.liq?.totals?.["24h"];
  const parts = [];
  if (fg) parts.push(`Fear & Greed <b>${fgText(fg)}</b>`);
  if (all?.total) parts.push(`${L("Liquidationen 24&nbsp;h", "Liquidations 24h")} <b>${usdShort(all.total)}</b> (${num(all.short / all.total * 100, 0)}${L(" % Shorts", "% shorts")})`);
  return parts.length ? `<div class="rg-crypto"><span class="muted">Crypto:</span> ${parts.join(" · ")}</div>` : "";
}
