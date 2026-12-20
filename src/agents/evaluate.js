// ---------------------------------------------------------------------------
// Prediction accountability.
//
// 1. A precise definition of the system's daily "call".
// 2. Grading: did PDI's total return (price + distributions) beat cash over
//    the next 20, 60 and 120 trading days?
// 3. A replay of the current agent system over the data it can see (in-sample:
//    its rules were designed with this period in view, so treat as a sanity check).
// 4. Walk-forward and held-out tests of the long-history rules since 2008, with
//    trading costs, against simple benchmarks.
// 5. Ablation: how much each agent / component adds.
// 6. A tamper-evident ledger of live calls (each entry hashes the previous one).
// ---------------------------------------------------------------------------
import { report } from './cio.js';
import { idxAt, DAY, iso } from './store.js';
import { histModelAt, trIndex, BT_COMPONENTS } from './backtest.js';
import { mean } from './lib.js';

export const MODEL_VERSION = '2026-12-20b'; // b: PDI 40-week trend added to the long-history rules
export const HORIZONS = [20, 60, 120];

import { callOf, CALL_RULES, leanOf } from './calls.js';
export { callOf, CALL_RULES, leanOf };
const SIGN = { constructive: 1, bearish: -1, neutral: 0 };

// PDI total return and cash return from the close on/after t over the next n trading days
export function forward(S, t, n) {
  const P = S.price; if (!P) return null;
  const i = idxAt(P, t); if (i < 0 || i + n >= P.length) return null;
  const a = P[i], b = P[i + n];
  const div = (S.pdiDiv || []).filter((x) => x.t > a.t && x.t <= b.t).reduce((s, x) => s + x.v, 0);
  const tr = ((b.v + div) / a.v - 1) * 100;
  const sofr = S.sofr ? S.sofr.filter((x) => x.t > a.t && x.t <= b.t).map((x) => x.v) : [];
  const cash = ((1 + (sofr.length ? mean(sofr) : 4) / 100) ** (n / 252) - 1) * 100;
  return { tr, cash, excess: tr - cash, endDate: b.d };
}

export function grade(call, fwd) {
  if (!fwd) return 'pending';
  if (call === 'neutral') return 'not graded';
  return (call === 'constructive' ? fwd.excess > 0 : fwd.excess < 0) ? 'right' : 'wrong';
}
export const gradeLean = (lean, fwd) => (!fwd ? 'pending' : !lean ? 'not graded' : (lean > 0) === (fwd.excess > 0) ? 'right' : 'wrong');

function stats(rows, h) {
  const g = rows.map((r) => ({ ...r, f: r.fwd[h] })).filter((r) => r.f);
  const graded = g.filter((r) => r.call !== 'neutral');
  const right = graded.filter((r) => grade(r.call, r.f) === 'right');
  const cons = g.filter((r) => r.call === 'constructive'), bear = g.filter((r) => r.call === 'bearish'), neu = g.filter((r) => r.call === 'neutral');
  const consRight = cons.filter((r) => r.f.excess > 0);
  const avg = (a) => (a.length ? mean(a.map((r) => r.f.excess)) : null);
  const base = g.length ? g.filter((r) => r.f.excess > 0).length / g.length : null;
  return {
    horizon: h, n: g.length, graded: graded.length,
    accuracy: graded.length ? right.length / graded.length : null,
    precision: cons.length ? consRight.length / cons.length : null, // constructive calls that beat cash
    falsePositive: cons.length ? 1 - consRight.length / cons.length : null,
    bearishHit: bear.length ? bear.filter((r) => r.f.excess < 0).length / bear.length : null,
    nCons: cons.length, nBear: bear.length, nNeutral: neu.length,
    avgAfterCons: avg(cons), avgAfterBear: avg(bear), avgAfterNeutral: avg(neu),
    worstAfterCons: cons.length ? Math.min(...cons.map((r) => r.f.excess)) : null,
    leanAccuracy: (() => { const l = g.filter((r) => r.lean); return l.length ? l.filter((r) => (r.lean > 0) === (r.f.excess > 0)).length / l.length : null; })(),
    nLean: g.filter((r) => r.lean).length,
    baseRate: base, // share of all dates where PDI beat cash: what a coin that always says "constructive" would score
  };
}

function calibration(rows, h = 60) {
  const bins = [[0, 25], [25, 50], [50, 70], [70, 101]];
  return bins.map(([lo, hi]) => {
    const r = rows.filter((x) => x.reversal != null && x.reversal >= lo && x.reversal < hi && x.fwd[h]);
    return { range: `${lo}–${Math.min(hi, 100)}`, n: r.length, beatCash: r.length ? r.filter((x) => x.fwd[h].excess > 0).length / r.length : null, avgExcess: r.length ? mean(r.map((x) => x.fwd[h].excess)) : null };
  });
}

// Replay the live agent system weekly over the period it has data for
export function replay(store, ctx, { stepDays = 7, skip = [] } = {}) {
  const S = store.S;
  if (!S.oas || !S.price) return null;
  const start = S.oas[0].t + 365 * DAY;
  const rows = [];
  for (let t = start; t <= store.tNow; t += stepDays * DAY) {
    const r = report(store, t, ctx, ['pattern', 'stress', 'quality', 'referee', ...skip]);
    const call = callOf(r.health, r.reversal);
    const fwd = Object.fromEntries(HORIZONS.map((h) => [h, forward(S, t, h)]));
    rows.push({ date: iso(t), t, health: r.health, reversal: r.reversal, confidence: r.confidence, call, lean: leanOf(r.health), fwd, dirs: Object.fromEntries(Object.values(r.agents).map((a) => [a.id, a.direction])) });
  }
  return rows;
}

export function summarizeReplay(rows) {
  if (!rows?.length) return null;
  return { from: rows[0].date, to: rows.at(-1).date, weeks: rows.length, byHorizon: HORIZONS.map((h) => stats(rows, h)), calibration: calibration(rows), healthCalibration: calibrationHealth(rows) };
}
function calibrationHealth(rows, h = 60) {
  const bins = [[0, 35], [35, 50], [50, 65], [65, 101]];
  return bins.map(([lo, hi]) => {
    const r = rows.filter((x) => x.health != null && x.health >= lo && x.health < hi && x.fwd[h]);
    return { range: `${lo}–${Math.min(hi, 100)}`, n: r.length, beatCash: r.length ? r.filter((x) => x.fwd[h].excess > 0).length / r.length : null };
  });
}

// Each agent's own direction graded the same way (60-day)
export function agentRecords(rows, h = 60) {
  const ids = Object.keys(rows?.[0]?.dirs || {});
  return ids.map((id) => {
    let right = 0, calls = 0;
    for (const r of rows) { const d = r.dirs[id], f = r.fwd[h]; if (!d || !f) continue; calls++; if ((d > 0 && f.excess > 0) || (d < 0 && f.excess < 0)) right++; }
    return { id, calls, hitRate: calls >= 10 ? right / calls : null };
  });
}

// Remove one agent at a time and see whether the call gets better or worse
export function ablation(store, ctx, ids, base) {
  const b = stats(base, 60);
  return ids.map((id) => {
    const rows = replay(store, ctx, { skip: [id] });
    const st = stats(rows, 60);
    // Lean accuracy is graded every week, so it is the steadier measure of an agent's contribution
    return { id, leanWith: b.leanAccuracy, leanWithout: st.leanAccuracy, accuracyWith: b.accuracy, accuracyWithout: st.accuracy, effect: st.leanAccuracy != null && b.leanAccuracy != null ? b.leanAccuracy - st.leanAccuracy : null };
  });
}

// ---------------------------------------------------------------------------
// Long-history rules: walk-forward, held-out test, benchmarks, component ablation
// ---------------------------------------------------------------------------
const GRID = [];
for (const entry of [55, 60, 65, 70]) for (const exit of [30, 35, 40, 45]) for (const reentry of [50, 55]) GRID.push({ entry, exit, reentry });
export const COST = 0.001; // 0.10% each time the strategy switches between fund and cash

function weeklyGrid(H, from) {
  const t0 = new Date(from + 'T00:00:00Z').getTime(), out = [];
  for (let t = t0; t <= H.hyg.at(-1).t; t += 7 * DAY) out.push(t);
  return out;
}

// Positions from scores; params may change by year (walk-forward)
function positions(rows, paramsFor) {
  let state = true, on = 0, off = 0, norm = 0;
  return rows.map((r) => {
    const p = paramsFor(r.t);
    on = r.score >= p.entry && r.gate ? on + 1 : 0;
    off = r.score != null && r.score <= p.exit ? off + 1 : 0;
    norm = r.score >= p.reentry ? norm + 1 : 0;
    if (state && off >= 2) state = false;
    else if (!state && (on >= 2 || norm >= 4)) state = true;
    return state;
  });
}

export function equity(grid, tr, pos, H, i0, i1, cost = COST) {
  let v = 1, prev = null; const out = [];
  let switches = 0, inv = 0, n = 0;
  for (let i = i0; i <= i1; i++) {
    if (tr[i] == null || tr[i - 1] == null || i === i0) { out.push(v); continue; }
    const held = pos[i - 1];
    const f = H.ff ? (() => { const j = idxAt(H.ff, grid[i - 1]); return j >= 0 ? H.ff[j].v : 0; })() : 0;
    v *= held ? tr[i] / tr[i - 1] : 1 + f / 100 / 52;
    if (prev != null && held !== prev) { v *= 1 - cost; switches++; }
    prev = held; n++; if (held) inv++;
    out.push(v);
  }
  return { curve: out, switches, invested: n ? inv / n : null };
}

function perf(curve, grid, i0, H) {
  const v = curve.filter((x) => x != null);
  if (v.length < 20) return null;
  const yrs = (v.length - 1) / 52;
  let pk = v[0], dd = 0;
  for (const x of v) { pk = Math.max(pk, x); dd = Math.min(dd, x / pk - 1); }
  const rets = v.slice(1).map((x, i) => x / v[i] - 1);
  const cash = grid.slice(i0 + 1, i0 + v.length).map((t) => { const j = H.ff ? idxAt(H.ff, t) : -1; return j >= 0 ? H.ff[j].v / 100 / 52 : 0; });
  const ex = rets.map((r, i) => r - (cash[i] || 0));
  const sd = Math.sqrt(mean(ex.map((x) => (x - mean(ex)) ** 2))) * Math.sqrt(52);
  return { total: (v.at(-1) / v[0] - 1) * 100, cagr: ((v.at(-1) / v[0]) ** (1 / yrs) - 1) * 100, maxDD: dd * 100, vol: Math.sqrt(mean(rets.map((x) => (x - mean(rets)) ** 2))) * Math.sqrt(52) * 100, sharpe: sd ? (mean(ex) * 52) / sd : null };
}

function bestParams(rows, grid, tr, H, i0, i1) {
  let best = null;
  for (const p of GRID) {
    const pos = positions(rows, () => p);
    const e = equity(grid, tr, pos, H, i0, i1);
    const st = perf(e.curve, grid, i0, H);
    if (st?.sharpe != null && (!best || st.sharpe > best.sharpe)) best = { ...p, sharpe: st.sharpe };
  }
  return best;
}

export function longHistoryTests(H, { holdoutFrom = '2020-01-01', drop = [] } = {}) {
  if (!H?.hyg || !H?.baa) return null;
  const grid = weeklyGrid(H, '2008-01-04');
  const rows = grid.map((t) => ({ t, ...histModelAt(H, t, drop) }));
  const hyTR = trIndex(H.hyg, H.hygDiv, grid);
  const pdiTR = H.pdi ? trIndex(H.pdi, H.pdiDiv, grid) : grid.map(() => null);
  const idxOf = (d) => grid.findIndex((t) => t >= new Date(d + 'T00:00:00Z').getTime());
  const iHold = idxOf(holdoutFrom), iEnd = grid.length - 1;
  const iPdi = pdiTR.findIndex((x) => x != null);

  // Walk-forward: each year uses parameters chosen only on earlier years
  const years = [...new Set(grid.map((t) => new Date(t).getUTCFullYear()))].filter((y) => y >= 2010);
  const chosen = {};
  for (const y of years) {
    const iTrainEnd = idxOf(`${y}-01-01`) - 1;
    chosen[y] = bestParams(rows, grid, hyTR, H, 0, iTrainEnd);
  }
  const wfPos = positions(rows, (t) => chosen[new Date(t).getUTCFullYear()] || GRID[0]);
  const i2010 = idxOf('2010-01-01');

  // Held-out test: parameters chosen once on data before the hold-out start, never adjusted
  const hp = bestParams(rows, grid, hyTR, H, 0, iHold - 1);
  const hPos = positions(rows, () => hp);

  const run = (tr, pos, i0) => { const e = equity(grid, tr, pos, H, i0, iEnd); return { ...perf(e.curve, grid, i0, H), switches: e.switches, invested: e.invested, curve: e.curve }; };
  const always = grid.map(() => true);

  // Benchmarks (all with the same trading cost)
  const pdiPx = H.pdi ? grid.map((t) => { const j = idxAt(H.pdi, t); return j >= 0 ? H.pdi[j].v : null; }) : [];
  const maPos = grid.map((_, i) => { const w = pdiPx.slice(Math.max(0, i - 39), i + 1).filter((x) => x != null); return w.length >= 30 ? pdiPx[i] > mean(w) : true; });
  const navPx = H.pdiNav ? grid.map((t) => { const j = idxAt(H.pdiNav, t); return j >= 0 ? H.pdiNav[j].v : null; }) : null;
  const prem = navPx ? grid.map((_, i) => (pdiPx[i] && navPx[i] ? (pdiPx[i] / navPx[i] - 1) * 100 : null)) : null;
  const discPos = prem ? grid.map((_, i) => { const w = prem.slice(Math.max(0, i - 51), i + 1).filter((x) => x != null); if (w.length < 26 || prem[i] == null) return true; const m = mean(w), sd = Math.sqrt(mean(w.map((x) => (x - m) ** 2))); return prem[i] < m + sd; }) : null;
  const spreadPos = grid.map((t) => { const a = H.baa && idxAt(H.baa, t), b = H.baa && idxAt(H.baa, t - 91 * DAY); return a >= 0 && b >= 0 ? H.baa[a].v - H.baa[b].v <= 0.3 : true; });

  const strip = (o) => { if (!o) return o; const { curve, ...rest } = o; return rest; };
  const table = (i0, label) => {
    const rowsOut = [
      ['Buy and hold PDI', run(pdiTR, always, i0)],
      ['Agents’ rules, walk-forward', i0 >= i2010 ? run(pdiTR, wfPos, i0) : null],
      ['Agents’ rules, fixed before hold-out', run(pdiTR, hPos, i0)],
      ['Simple trend rule (PDI above its 40-week average)', run(pdiTR, maPos, i0)],
      ['Discount only (sell when PDI is unusually expensive)', discPos ? run(pdiTR, discPos, i0) : null],
      ['Credit spread only (sell when spreads jump 0.3+ in 3 months)', run(pdiTR, spreadPos, i0)],
    ];
    return { label, from: iso(grid[i0]), to: iso(grid[iEnd]), rows: rowsOut.filter(([, v]) => v).map(([name, v]) => ({ name, ...strip(v) })) };
  };
  const pdiStart = Math.max(iPdi + 1, i2010);
  return {
    grid: grid.map(iso),
    chosen, holdoutParams: hp, holdoutFrom: iso(grid[iHold]),
    pdiFullPeriod: table(pdiStart, 'Since PDI began trading (walk-forward period)'),
    holdout: table(iHold, 'Held-out test period (never used to choose any setting)'),
    hygWalkForward: { ...strip(run(hyTR, wfPos, i2010)), buyHold: strip(run(hyTR, always, i2010)), from: iso(grid[i2010]) },
    curves: { pdiHold: run(pdiTR, always, pdiStart).curve, pdiWF: run(pdiTR, wfPos, pdiStart).curve, start: pdiStart },
    _internal: { rows, grid, pdiTR, hPos, iHold },
  };
}

// Drop each long-history component, re-choose settings on pre-hold-out data, measure the hold-out
export function componentAblation(H, holdoutFrom = '2020-01-01') {
  const base = longHistoryTests(H, { holdoutFrom });
  if (!base) return null;
  const pick = (r) => r.holdout.rows.find((x) => x.name.startsWith('Agents’ rules, fixed'));
  const b = pick(base);
  return BT_COMPONENTS.map(([k, name]) => {
    const r = longHistoryTests(H, { holdoutFrom, drop: [k] });
    const x = r && pick(r);
    return { key: k, name, sharpeWith: b?.sharpe, sharpeWithout: x?.sharpe, ddWith: b?.maxDD, ddWithout: x?.maxDD, effect: b?.sharpe != null && x?.sharpe != null ? b.sharpe - x.sharpe : null };
  });
}

// ---------------------------------------------------------------------------
// Ledger: tamper-evident list of live calls
// ---------------------------------------------------------------------------
export async function sha256(text) {
  if (globalThis.crypto?.subtle) {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const mod = 'node:crypto';
  const { createHash } = await import(/* @vite-ignore */ mod);
  return createHash('sha256').update(text).digest('hex');
}
const body = (e) => JSON.stringify({ ...e, hash: undefined });

export async function verifyLedger(entries) {
  let prev = 'genesis';
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.prevHash !== prev) return { ok: false, brokenAt: i, reason: 'link to previous entry does not match' };
    if ((await sha256(body(e))) !== e.hash) return { ok: false, brokenAt: i, reason: 'entry contents were changed after it was recorded' };
    prev = e.hash;
  }
  return { ok: true, count: entries.length };
}

export async function appendLedger(entries, rec) {
  if (entries.some((e) => e.date === rec.date)) return { entries, added: false };
  const e = { ...rec, prevHash: entries.length ? entries.at(-1).hash : 'genesis' };
  e.hash = await sha256(body(e));
  return { entries: [...entries, e], added: true };
}

export function gradeLedger(entries, store) {
  return entries.map((e) => {
    const t = new Date(e.date + 'T00:00:00Z').getTime();
    const res = Object.fromEntries(HORIZONS.map((h) => { const f = forward(store.S, t, h); return [h, f ? { ...f, result: grade(e.call, f), leanResult: gradeLean(e.lean, f) } : { result: 'pending', leanResult: 'pending' }]; }));
    return { ...e, results: res };
  });
}
