"use strict";
/* Overview building blocks: checking balances, this month's bills (paid / unpaid / expected / forecast) and a run rate with one-timers removed. */

/* ---------- 1. normalized run rate ---------- */
/* A one-timer is a big ticket from a payee you don't pay on a schedule and rarely see (two charges or fewer in the window);
   big Travel charges count too, since a trip isn't a monthly cost. Everything else is the run rate. */
function runRate() {
  const aw = analysisWindow(12), rows = D.spend.filter(t => t.day >= aw.lo && t.day <= aw.hi), M = aw.M;
  const rec = recurring(), recV = new Set(rec.map(r => r.v)), isFixed = committedTest();
  const cutoff = Math.max(400, 5 * median(rows.filter(t => t.amt < 0).map(t => t.s)));
  const cnt = new Map(); rows.forEach(t => cnt.set(t.v, (cnt.get(t.v) || 0) + 1));
  const oneTime = t => t.amt < 0 && t.s >= cutoff && !recV.has(t.v) && (cnt.get(t.v) <= 2 || t.c === "Travel");
  const months = aw.partial ? [...new Set(rows.map(t => t.m))].sort() : aw.months;
  const by = Object.fromEntries(months.map(m => [m, { m, committed: 0, flexible: 0, one: 0 }]));
  const ones = [];
  for (const t of rows) {
    const b = by[t.m]; if (!b) continue;
    if (oneTime(t)) { b.one += t.s; ones.push(t); } else if (isFixed(t)) b.committed += t.s; else b.flexible += t.s;
  }
  const series = months.map(m => by[m]), tot = k => sum(series, b => b[k]);
  const committed = tot("committed") / M, flexible = tot("flexible") / M, one = tot("one") / M;
  const normalized = committed + flexible, raw = normalized + one;
  const last3 = series.slice(-3), recent = last3.length ? sum(last3, b => b.committed + b.flexible) / last3.length : normalized;
  const nonRec = sum(rows.filter(t => !recV.has(t.v) && !oneTime(t)), t => t.s) / M; // monthly spend outside detected bills, for the forecast
  return { aw, M, series, committed, flexible, one, normalized, raw, recent, ones: ones.sort((a, b) => b.s - a.s), cutoff, nonRec, recV };
}

function runRateSection(g, rr) {
  const t3 = rr.recent - rr.normalized, trend = Math.abs(t3) < rr.normalized * .03 ? "in line with the longer average" : `${fmt0(Math.abs(t3))} ${t3 > 0 ? "above" : "below"} the longer average`;
  g.append(h("div", { class: "span-12" }, h("div", { class: "kgroup" }, "Run rate without one-timers"), h("div", { class: "kpis" },
    kpi("Normalized run rate", fmt0(rr.normalized), "per month, one-timers removed", true),
    kpi("Bills and committed", fmt0(rr.committed), "rent, utilities, subscriptions, steady charges"),
    kpi("Everyday spending", fmt0(rr.flexible), "groceries, dining, shopping and the rest"),
    kpi("One-timers taken out", fmt0(rr.one), `${rr.ones.length} charge${rr.ones.length === 1 ? "" : "s"}; plain average would be ${fmt0(rr.raw)}`),
    kpi("Last 3 months", fmt0(rr.recent), trend))));
  const c = card({ title: "Monthly spending, split into run rate and one-timers", span: 7, height: 300,
    sub: `Average over ${rr.aw.partial ? "the data so far" : rr.M + " complete months"}. Dark bars are the run rate; the gray cap is what was taken out.`,
    table: () => ({ cols: ["Month", "Bills and committed", "Everyday", "One-timers"], num: [1, 2, 3], rows: rr.series.map(b => [b.m, fmt0(b.committed), fmt0(b.flexible), fmt0(b.one)]) }) });
  c.draw(() => {
    const t = T(), x = rr.series.map(b => b.m);
    const bar = (name, key, color) => ({ name, type: "bar", stack: "s", data: rr.series.map(b => Math.round(b[key])), itemStyle: { color }, barMaxWidth: 34 });
    return baseOpt({ legend: { ...baseOpt().legend, right: 0, left: "auto" }, grid: { left: 56, right: 24, top: 34, bottom: 28 },
      tooltip: { ...baseOpt().tooltip, trigger: "axis", valueFormatter: v => fmt0(v) },
      xAxis: { type: "category", data: x, ...axisStyle(), splitLine: { show: false } }, yAxis: moneyAxis(),
      series: [bar("Bills and committed", "committed", t.accent), bar("Everyday", "flexible", t.mid || t.ink2), bar("One-timers", "one", t.other),
        { name: "Run rate", type: "line", data: x.map(() => Math.round(rr.normalized)), symbol: "none", lineStyle: { color: t.ink, width: 2, type: "dashed" }, itemStyle: { color: t.ink },
          endLabel: { show: true, formatter: p => `Run rate\n${fmt0(p.value)}`, color: t.ink, fontSize: 11, distance: 6 } }] });
  });
  const top = rr.ones.slice(0, 8);
  g.append(c.root, h("div", { class: "card span-5" }, h("div", { class: "hd" }, h("div", {}, h("h2", {}, "What was taken out"),
    h("div", { class: "sub" }, `Charges of ${fmt0(rr.cutoff)} or more from payees you rarely use and don't pay on a schedule. Annual or irregular bills land here too: real costs, just not monthly.`))),
    top.length ? h("div", { class: "tablev", style: "max-height:none" }, tableEl(["Date", "Payee", "Category", "Amount"], top.map(t => [dlabel(t.day), t.v, t.c, fmt0(t.s)]), [3])) : h("div", { class: "note ok" }, "No one-timers stood out, so the run rate is the plain average.")));
}

/* ---------- 2. this month's bills ---------- */
/* Dates a recurring charge should land on from its last payment through the end of the month. Monthly bills keep their day of the month. */
function expectedDates(r, me) {
  const out = [];
  if (r.cad === "Monthly") {
    const dom = +isoOf(r.last).slice(8);
    for (let k = 1; k < 4; k++) {
      const m = monthShift(isoOf(r.last).slice(0, 7), k), dim = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate(), d = dayNum(m + "-" + String(Math.min(dom, dim)).padStart(2, "0"));
      if (d > me) break; out.push(d);
    }
  } else for (let d = r.last + r.gap; d <= me; d += r.gap) out.push(d);
  return out;
}

function billsCheck(rr) {
  const ms = monthStartDay(D.curMonth), me = monthStartDay(monthShift(D.curMonth, 1)) - 1, today = D.asOf, dim = me - ms + 1, dom = today - ms + 1;
  const rows = [];
  for (const r of recurring()) {
    const paid = D.spend.filter(t => t.v === r.v && t.amt < 0 && t.day >= ms);
    paid.forEach(t => rows.push({ st: "paid", v: r.v, c: r.c, day: t.day, amt: t.s, usual: r.typ }));
    let lastSeen = Math.max(r.last, ...paid.map(t => t.day));
    for (const d of expectedDates({ ...r, last: lastSeen }, me)) {
      if (d < ms && paid.length) continue;
      rows.push(d <= today ? { st: "unpaid", v: r.v, c: r.c, day: d, amt: r.typ, usual: r.typ } : { st: "expected", v: r.v, c: r.c, day: d, amt: r.typ, usual: r.typ });
    }
  }
  const left = Math.max(0, me - today), forecast = rr.nonRec * left / dim;
  const spentOther = sum(D.spend.filter(t => t.day >= ms && !rr.recV.has(t.v)), t => t.s);
  const tot = st => sum(rows.filter(r => r.st === st), r => r.amt), pending = sum(D.pending.filter(p => p.amt < 0), p => -p.amt);
  return { rows, ms, me, left, forecast, spentOther, paid: tot("paid"), unpaid: tot("unpaid"), expected: tot("expected"), pending, dim, dom };
}

function billsSection(g, rr) {
  const b = billsCheck(rr), p = position(), toCome = b.unpaid + b.expected + b.forecast, total = b.paid + toCome + b.spentOther;
  const order = { unpaid: 0, expected: 1, paid: 2 }, label = { paid: ["good", "✓", "Paid"], unpaid: ["watch", "!", "Not posted yet"], expected: ["info", "~", "Expected"] };
  const body = b.rows.sort((x, y) => order[x.st] - order[y.st] || (x.st === "paid" ? y.day - x.day : x.day - y.day)).map(r => {
    const [lv, gl, word] = label[r.st], late = r.st === "unpaid" ? ` (${D.asOf - r.day}d late)` : "", diff = r.st === "paid" && r.usual ? (r.amt / r.usual - 1) : 0;
    return [h("span", {}, h("span", { class: "gl " + lv, "aria-hidden": "true" }, gl), " ", word + late), r.v, r.c, dlabel(r.day), fmt2(r.amt), r.st === "paid" ? (Math.abs(diff) < .03 ? "as usual" : (diff > 0 ? "+" : "") + Math.round(diff * 100) + "% vs usual " + fmt2(r.usual)) : "usual " + fmt2(r.usual)];
  });
  body.push([h("span", {}, h("span", { class: "gl info", "aria-hidden": "true" }, "≈"), " Forecast"), "Everyday spending still to come", "From run rate", `${b.left} days left`, fmt2(b.forecast), `${fmt0(rr.nonRec)} a month outside bills, pro-rated`]);
  g.append(h("div", { class: "span-12" }, h("div", { class: "kgroup" }, `Bills this month (${isoOf(b.ms).slice(0, 7)})`), h("div", { class: "kpis" },
    kpi("Paid so far", fmt0(b.paid), "recurring bills that posted"),
    kpi("Not posted yet", fmt0(b.unpaid), b.unpaid ? "due by now, nothing seen from the payee" : "nothing overdue"),
    kpi("Expected later", fmt0(b.expected), "bills inferred from their usual dates"),
    kpi("Everyday still to come", fmt0(b.forecast), "run rate x days left"),
    kpi("Cash after all of it", fmt0(p.cash - toCome), `of ${fmt0(p.cash)} in the bank, before any income`, true))));
  g.append(h("div", { class: "card span-12" }, h("div", { class: "hd" }, h("div", {}, h("h2", {}, "Bills: paid, unpaid, expected, forecast"),
    h("div", { class: "sub" }, `Known bills are recurring charges found in your history (3+ steady charges). "Not posted yet" means the usual date has passed and the payee hasn't charged you${b.pending ? `, and ${fmt0(b.pending)} is still pending at the bank, which may be one of them` : ""}. Expected dates are inferred from the last payment. The month projects to about ${fmt0(total)}.`))),
    h("div", { class: "tablev", style: "max-height:none" }, tableEl(["Status", "Bill", "Category", "Date", "Amount", "Check"], body, [4]))));
}

/* ---------- 3. checking balances ---------- */
function balancesSection(g) {
  const banks = Object.entries(D.accts).filter(([, a]) => a.kind === "bank"), chk = banks.filter(([, a]) => /check|spend|everyday/i.test(a.name)), list = chk.length ? chk : banks;
  const rows = list.map(([id, a]) => {
    const wk = a.balance - sum(D.txs.filter(t => t.a === id && t.day > D.asOf - 7), t => t.amt), age = a.balance_date ? (nowSec() - a.balance_date) / 3600 : null;
    return { id, name: acctShort(id), bal: a.balance, chg: a.balance - wk, age };
  }).sort((x, y) => y.bal - x.bal);
  const ageTxt = hrs => hrs == null ? "unknown" : hrs < 1 ? "just now" : hrs < 36 ? Math.round(hrs) + "h ago" : Math.round(hrs / 24) + "d ago";
  g.append(h("div", { class: "card span-12" }, h("div", { class: "hd" }, h("div", {}, h("h2", {}, chk.length ? "Checking accounts" : "Bank accounts"),
    h("div", { class: "sub" }, `Balance as last reported by the bank. Total ${fmt0(sum(rows, r => r.bal))}. Change is over the last 7 days, from posted transactions.`))),
    h("div", { class: "tablev", style: "max-height:none" }, tableEl(["Account", "Balance", "Last 7 days", "Updated"], rows.map(r => [r.name, fmt2(r.bal), (r.chg >= 0 ? "+" : "-") + fmt0(Math.abs(r.chg)), h("span", { class: r.age != null && r.age > 36 ? "warn" : "" }, ageTxt(r.age) + (r.age != null && r.age > 36 ? " (stale)" : ""))]), [1, 2]))));
}
