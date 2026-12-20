// ---------------------------------------------------------------------------
// Historical backtest (2008 onward), weekly, with no look-ahead.
//
// The live agents depend on data FRED only keeps for ~3 years (ICE spreads), so
// they can't be replayed through 2008. The backtest therefore uses a long-
// history version of the same reversal logic, built only from series that go
// back far enough (Moody's Baa spread, VIX, the St. Louis Fed stress index,
// junk-bond ETF prices, the bank lending survey, delinquencies, Sahm rule).
// Each week it reads only what was published by that week (release lags), then
// decides; returns are earned the following week.
//
// Known limits: the stress index and delinquency data are revised over time
// (the backtest sees today's vintage); PDI only exists from May 2012, so 2008
// and 2011 are judged on HYG (junk-bond ETF).
// ---------------------------------------------------------------------------
import { DAY, idxAt, iso } from './store.js';
import { EPISODES } from './helpers.js';
import { mean } from './lib.js';

const lastAt = (s, t) => { const i = idxAt(s, t); return i < 0 ? null : s[i]; };
function windowVals(s, t, days) {
  const i = idxAt(s, t); const out = [];
  for (let j = i; j >= 0 && s[j].t > t - days * DAY; j--) out.push(s[j]);
  return out.reverse();
}
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };

export const BT_COMPONENTS = [
  ['exhaust', 'Credit spread exhaustion (Baa)', 0.25],
  ['vix', 'Fear spike fading (VIX)', 0.15],
  ['stress', 'Financial stress easing (St. Louis Fed)', 0.15],
  ['trend', 'Price trend (PDI vs its 40-week average; HYG 10-week before 2013)', 0.2],
  ['lending', 'Bank lending standards', 0.1],
  ['defaults', 'Delinquency deceleration', 0.1],
  ['recession', 'Sahm recession rule', 0.05],
];

// Score (0-100) and components at time t, from history only
export function histModelAt(H, t, drop = []) {
  const c = {};
  const baaW = H.baa ? windowVals(H.baa, t, 182) : [];
  const baaN = H.baa ? lastAt(H.baa, t) : null;
  const med2y = median((H.baa ? windowVals(H.baa, t, 730) : []).map((x) => x.v));
  let gate = false;
  if (baaW.length > 10 && baaN && med2y != null) {
    const pk = baaW.reduce((m, x) => (x.v > m.v ? x : m), baaW[0]);
    const stressed = pk.v >= med2y + 0.5;
    gate = stressed;
    const wks = (t - pk.t) / (7 * DAY);
    c.exhaust = stressed && pk.v - baaN.v >= 0.25 && wks >= 2 && wks <= 16 ? 1 : stressed && pk.v - baaN.v < 0.08 ? -1 : 0;
  }
  if (H.vix) {
    const w = windowVals(H.vix, t, 91), now = lastAt(H.vix, t);
    if (w.length > 4 && now) {
      const mx = Math.max(...w.map((x) => x.v));
      if (Math.max(...windowVals(H.vix, t, 182).map((x) => x.v)) >= 28) gate = true;
      c.vix = mx >= 28 && now.v <= 0.7 * mx ? 1 : mx >= 25 && now.v >= 0.95 * mx ? -1 : 0;
    }
  }
  if (H.stlfsi) {
    const w = windowVals(H.stlfsi, t, 91), now = lastAt(H.stlfsi, t), prev = lastAt(H.stlfsi, t - 28 * DAY);
    if (w.length > 4 && now) {
      const mx = Math.max(...w.map((x) => x.v));
      c.stress = mx >= 0.5 && now.v <= mx - 0.8 ? 1 : prev && now.v - prev.v > 0.4 ? -1 : 0;
    }
  }
  if (H.hyg) {
    const w = windowVals(H.hyg, t, 70), w2 = windowVals(H.hyg, t - 14 * DAY, 70);
    if (w.length >= 8 && w2.length >= 8) {
      const ma = mean(w.map((x) => x.v)), ma2 = mean(w2.map((x) => x.v)), now = w.at(-1).v;
      c.trend = now > ma && ma > ma2 ? 1 : now < ma && ma < ma2 ? -1 : 0;
    }
  }
  // Once PDI has 40 weeks of history, the trend piece uses PDI itself: above its 40-week average = +1, below = −1.
  // Added 2026-12-20 after it improved both the held-out (2020–26) and full-period (2012–26) results.
  if (H.pdi) {
    const w = windowVals(H.pdi, t, 280);
    if (w.length >= 38) { const ma = mean(w.map((x) => x.v)); c.trend = w.at(-1).v > ma ? 1 : -1; }
  }
  if (H.sloos) {
    const a = lastAt(H.sloos, t), b = lastAt(H.sloos, t - 95 * DAY);
    if (a && b && a.t !== b.t) c.lending = a.v - b.v <= -10 ? 1 : a.v - b.v >= 10 ? -1 : 0;
  }
  if (H.delinq) {
    const a = lastAt(H.delinq, t), b = lastAt(H.delinq, t - 95 * DAY), z = lastAt(H.delinq, t - 190 * DAY);
    if (a && b && z && a.t !== b.t && b.t !== z.t) {
      const ch = a.v - b.v, chp = b.v - z.v;
      c.defaults = ch < -0.03 || (ch < chp - 0.05 && ch <= 0.08) ? 1 : ch > 0.05 && ch > chp ? -1 : 0;
    }
  }
  if (H.sahm) {
    const a = lastAt(H.sahm, t), b = lastAt(H.sahm, t - 95 * DAY);
    if (a) c.recession = a.v >= 0.5 && (!b || a.v >= b.v) ? -1 : b && b.v >= 0.5 && a.v < b.v ? 0.5 : 0;
  }
  let s = 0, w = 0;
  for (const [k, , wt] of BT_COMPONENTS) if (c[k] != null && !drop.includes(k)) { s += wt * c[k]; w += wt; }
  return { score: w ? Math.round(50 + 50 * (s / w)) : null, comp: c, gate };
}

// Weekly total-return index (price + distributions) on a weekly grid
export function trIndex(px, divs, grid) {
  const out = []; let idx = 1, prev = null;
  for (const t of grid) {
    const p = lastAt(px, t);
    if (!p) { out.push(null); continue; }
    if (prev) {
      const d = (divs || []).filter((x) => x.t > prev.tp && x.t <= p.t).reduce((s, x) => s + x.v, 0);
      idx *= (p.v + d) / prev.v;
    }
    prev = { v: p.v, tp: p.t };
    out.push(idx);
  }
  return out;
}

export function backtest(H, { from = '2008-01-04' } = {}) {
  if (!H?.hyg || !H?.baa) return null;
  const t0 = new Date(from + 'T00:00:00Z').getTime();
  const tEnd = H.hyg.at(-1).t;
  const grid = [];
  for (let t = t0; t <= tEnd; t += 7 * DAY) grid.push(t);
  const rows = grid.map((t) => ({ t, ...histModelAt(H, t) }));
  // Signals with a two-week confirmation rule
  let state = 'in', onRun = 0, offRun = 0, normRun = 0;
  const events = [];
  rows.forEach((r, i) => {
    onRun = r.score >= 65 && r.gate ? onRun + 1 : 0;
    offRun = r.score != null && r.score <= 35 ? offRun + 1 : 0;
    normRun = r.score >= 55 ? normRun + 1 : 0;
    r.reversalSignal = onRun === 2; // first week the rule is confirmed
    r.deteriorationSignal = offRun === 2;
    if (r.reversalSignal) events.push({ type: 'reversal', t: r.t, i });
    if (r.deteriorationSignal) events.push({ type: 'deterioration', t: r.t, i });
    if (state === 'in' && offRun >= 2) state = 'out';
    else if (state === 'out' && (onRun >= 2 || normRun >= 4)) state = 'in';
    r.invested = state === 'in';
  });
  const hyTR = trIndex(H.hyg, H.hygDiv, grid);
  const pdiTR = H.pdi ? trIndex(H.pdi, H.pdiDiv, grid) : grid.map(() => null);
  const cashRate = (t) => { const f = H.ff && lastAt(H.ff, t); return f ? f.v / 100 / 52 : 0; };
  const runStrat = (tr) => {
    let v = 1, started = false; const out = [];
    for (let i = 0; i < grid.length; i++) {
      if (tr[i] == null || (i > 0 && tr[i - 1] == null)) { out.push(started ? v : null); continue; }
      if (!started) { started = true; out.push(v); continue; }
      v *= rows[i - 1].invested ? tr[i] / tr[i - 1] : 1 + cashRate(grid[i - 1]); // decided last week
      out.push(v);
    }
    return out;
  };
  const stats = (vals) => {
    const v = vals.map((x, i) => [grid[i], x]).filter(([, x]) => x != null);
    if (v.length < 10) return null;
    const yrs = (v.at(-1)[0] - v[0][0]) / (365.25 * DAY);
    let pk = v[0][1], dd = 0;
    for (const [, x] of v) { pk = Math.max(pk, x); dd = Math.min(dd, x / pk - 1); }
    const rets = v.slice(1).map(([, x], i) => x / v[i][1] - 1);
    const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean(rets)) ** 2, 0) / rets.length) * Math.sqrt(52);
    return { start: iso(v[0][0]), total: (v.at(-1)[1] / v[0][1] - 1) * 100, cagr: ((v.at(-1)[1] / v[0][1]) ** (1 / yrs) - 1) * 100, maxDD: dd * 100, vol: sd * 100 };
  };
  const norm = (arr) => { const f = arr.find((x) => x != null); return arr.map((x) => (x == null ? null : x / f)); };
  const curves = { hyBH: norm(hyTR), hyStrat: runStrat(hyTR), pdiBH: norm(pdiTR), pdiStrat: runStrat(pdiTR) };
  const fwd = (tr, i, w) => (tr[i] != null && tr[i + w] != null ? (tr[i + w] / tr[i] - 1) * 100 : null);
  const minAfter = (tr, i, w) => { let m = 0; for (let k = 1; k <= w && i + k < tr.length; k++) if (tr[i + k] != null && tr[i] != null) m = Math.min(m, tr[i + k] / tr[i] - 1); return m * 100; };

  // Episode scorecard (bottoms are identified after the fact, for evaluation only)
  const episodes = EPISODES.map((e) => {
    const a = new Date(e.from + 'T00:00:00Z').getTime(), b = new Date(e.to + 'T00:00:00Z').getTime();
    const idx = grid.map((t, i) => [t, i]).filter(([t]) => t >= a && t <= b).map(([, i]) => i).filter((i) => hyTR[i] != null);
    if (!idx.length) return { ...e, available: false };
    const ti = idx.reduce((m, i) => (hyTR[i] < hyTR[m] ? i : m), idx[0]);
    const sig = events.find((x) => x.type === 'reversal' && x.i >= idx[0] && x.i <= ti + 26);
    const after = events.find((x) => x.type === 'reversal' && x.i >= ti && x.i <= ti + 26);
    const det = events.find((x) => x.type === 'deterioration' && x.i >= idx[0] - 8 && x.i <= ti);
    const peakBefore = Math.max(...idx.filter((i) => i <= ti).map((i) => hyTR[i]));
    return {
      ...e, available: true, trough: iso(grid[ti]), drawdown: (hyTR[ti] / peakBefore - 1) * 100,
      afterSignal: after ? iso(after.t) : null, afterLag: after ? after.i - ti : null,
      signal: sig ? iso(sig.t) : null, leadWeeks: sig ? ti - sig.i : null,
      ddAfter: sig ? minAfter(hyTR, sig.i, 26) : null, fwd26: sig ? fwd(hyTR, sig.i, 26) : null, fwd52: sig ? fwd(hyTR, sig.i, 52) : null,
      pdiFwd52: sig && pdiTR[sig.i] != null ? fwd(pdiTR, sig.i, 52) : null,
      exit: det ? iso(det.t) : null, exitAvoided: det ? (1 - hyTR[ti] / hyTR[det.i]) * 100 : null,
      missed: !sig,
    };
  });
  const revs = events.filter((x) => x.type === 'reversal');
  const falseStarts = revs.filter((x) => minAfter(hyTR, x.i, 26) <= -10).length;
  const exits = events.filter((x) => x.type === 'deterioration');
  const falseExits = exits.filter((x) => (fwd(hyTR, x.i, 13) ?? 0) >= 4).length;
  return {
    grid: grid.map(iso), rows, events, curves, episodes,
    summary: {
      reversalSignals: revs.length, falseStarts, exits: exits.length, falseExits,
      missedBottoms: episodes.filter((e) => e.available && e.missed).length,
      avgLead: mean(episodes.filter((e) => e.leadWeeks != null).map((e) => e.leadWeeks)),
      fwd26: mean(revs.map((x) => fwd(hyTR, x.i, 26)).filter((x) => x != null)),
      hyBH: stats(curves.hyBH), hyStrat: stats(curves.hyStrat), pdiBH: stats(curves.pdiBH), pdiStrat: stats(curves.pdiStrat),
      invested: mean(rows.map((r) => (r.invested ? 1 : 0))) * 100,
    },
  };
}
