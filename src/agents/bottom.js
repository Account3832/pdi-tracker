// ---------------------------------------------------------------------------
// Bottom finder: a "3 of 4 signs within 4 weeks" rule for spotting that a credit
// sell-off has probably turned. Settings were chosen on HYG 2007–2019 only, then
// tested on HYG 2020–2026 and on PDI 2012–2026, which they never saw.
// Weekly, point-in-time: each week only uses data published by that week.
// ---------------------------------------------------------------------------
import { idxAt, DAY } from './store.js';

const WEEK = 7 * DAY;
export const BOTTOM_RULE = {
  version: '2026-12-20',
  needed: 3, window: 4, refractory: 8,
  signs: {
    spread: { a: 0.2, b: 0.1, label: 'Credit spreads easing', explain: 'The Baa corporate bond spread is at least 0.20 points above its 2-year median (there has been real stress) and has fallen at least 0.10 from its 3-month high.' },
    vix: { p: 25, k: 0.2, label: 'Fear fading', explain: 'The VIX fear gauge went above 25 in the last 8 weeks and is now at least 20% below that peak.' },
    stress: { s: 1, r: 0.25, label: 'Financial stress easing', explain: 'The St. Louis Fed stress index went above 1 (well above normal) in the last 13 weeks and has since dropped at least 0.25.' },
    thrust: { dd: 7, u: 3, label: 'Price bouncing', explain: 'PDI’s total return fell at least 7% from its 1-year high in the last 13 weeks and has since bounced at least 3% off its low.' },
  },
  tested: {
    design: 'HYG 2007–2019: 6 of 7 bottoms, 0 false alarms',
    holdoutHyg: 'HYG 2020–2026 (never seen): 2 of 3 bottoms, 0 false alarms',
    holdoutPdi: 'PDI 2012–2026 (never seen): 5 of 7 bottoms, 0 false alarms',
    robustness: 'Across 768 nearby settings: PDI 3–5 of 7 bottoms (median 4), false alarms 0–1',
  },
};

export const STAGES = [
  { name: 'Calm', short: 'Calm', plain: 'No sell-off: PDI is within 7% of its 1-year high.' },
  { name: 'Falling', short: 'Falling', plain: 'PDI is 7%+ below its 1-year high and none of the 4 bottom signs has appeared.' },
  { name: 'Washout', short: 'Washout', plain: 'PDI is 7%+ down and 1 or 2 of the 4 bottom signs have appeared. Selling may be tiring, but not confirmed.' },
  { name: 'Bottom signal', short: 'Bottom signal', plain: '3 or more of the 4 signs appeared within 4 weeks (or did so in the last 13 weeks). The odds of a bottom have improved.' },
  { name: 'Reversal confirmed', short: 'Reversal', plain: 'A bottom signal fired in the last 6 months AND PDI’s price is back above its 40-week average.' },
];
const at = (s, t) => { const i = idxAt(s, t); return i >= 0 ? s[i].v : null; };
const win = (a, i, n, f) => { let m = null; for (let j = Math.max(0, i - n + 1); j <= i; j++) if (a[j] != null) m = m == null ? a[j] : f(m, a[j]); return m; };
const hi = (a, i, n) => win(a, i, n, Math.max), lo = (a, i, n) => win(a, i, n, Math.min);
const median = (a, i, n) => { const w = a.slice(Math.max(0, i - n + 1), i + 1).filter((x) => x != null).sort((x, y) => x - y); return w.length ? w[w.length >> 1] : null; };

export function weeklyGrid(H, from = '2006-01-06') {
  const end = Math.max(...['baa', 'vix', 'pdi', 'hyg'].filter((k) => H[k]).map((k) => H[k].at(-1).t));
  const g = []; for (let t = Date.parse(from + 'T00:00:00Z'); t <= end + 3 * DAY; t += WEEK) g.push(t);
  return g;
}
export function trOnGrid(px, div, grid) {
  const out = []; let idx = null, prev = null;
  for (const t of grid) {
    const i = idxAt(px, t + 3 * DAY); if (i < 0) { out.push(null); continue; }
    const p = px[i];
    if (prev == null) idx = 100;
    else { const d = (div || []).filter((x) => x.t > prev.t && x.t <= p.t).reduce((s, x) => s + x.v, 0); idx *= (p.v + d) / prev.v; }
    prev = p; out.push(idx);
  }
  return out;
}

// The four signs, week by week, for a target total-return index
export function signsOnGrid(H, grid, tr) {
  const R = BOTTOM_RULE.signs;
  const baa = grid.map((t) => (H.baa ? at(H.baa, t + 3 * DAY) : null));
  const vix = grid.map((t) => (H.vix ? at(H.vix, t + 3 * DAY) : null));
  const stl = grid.map((t) => (H.stlfsi ? at(H.stlfsi, t + 3 * DAY) : null));
  return grid.map((_, i) => {
    const med = i > 104 ? median(baa, i, 104) : null;
    const spread = baa[i] != null && med != null && baa[i] >= med + R.spread.a && baa[i] <= hi(baa, i, 13) - R.spread.b;
    const vpk = hi(vix, i, 8);
    const fear = vix[i] != null && vpk >= R.vix.p && vix[i] <= vpk * (1 - R.vix.k);
    const spk = hi(stl, i, 13);
    const stress = stl[i] != null && spk >= R.stress.s && stl[i] <= spk - R.stress.r;
    const l = lo(tr, i, 13), h52 = hi(tr, i, 52);
    const thrust = tr[i] != null && l != null && l <= h52 * (1 - R.thrust.dd / 100) && tr[i] >= l * (1 + R.thrust.u / 100);
    return { spread, vix: fear, stress, thrust, raw: { baa: baa[i], baaMed: med, baaHi: hi(baa, i, 13), vix: vix[i], vixPk: vpk, stl: stl[i], stlPk: spk, tr: tr[i], trLo: l, trHi: h52 } };
  });
}

export function bottomFires(signs) {
  const { needed, window, refractory } = BOTTOM_RULE;
  const keys = ['spread', 'vix', 'stress', 'thrust'];
  const on = signs.map((_, i) => keys.filter((k) => { for (let j = Math.max(0, i - window + 1); j <= i; j++) if (signs[j][k]) return true; return false; }).length >= needed);
  const fires = []; let last = -99;
  for (let i = 1; i < on.length; i++) if (on[i] && !on[i - 1] && i - last >= refractory) { fires.push(i); last = i; }
  return { on, fires };
}

// Bottoms found with hindsight (only used to grade the rule): a fall of dd% then a rise of 0.8×dd%
export function troughs(x, dd) {
  const out = []; let pk = null, lo = null, loI = null, falling = false;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]; if (v == null) continue;
    if (pk == null) { pk = v; continue; }
    if (!falling) { if (v > pk) pk = v; else if (v <= pk * (1 - dd / 100)) { falling = true; lo = v; loI = i; } }
    else if (v < lo) { lo = v; loI = i; }
    else if (v >= lo * (1 + (dd * 0.8) / 100)) { out.push({ i: loI, fall: (lo / pk - 1) * 100 }); falling = false; pk = v; }
  }
  return out;
}

const iso = (t) => new Date(t).toISOString().slice(0, 10);

// Everything the site needs: today's signs, the record on PDI, every past signal
export function bottomFinder(H) {
  if (!H?.pdi || !H?.baa || !H?.vix) return null;
  const grid = weeklyGrid(H);
  const tr = trOnGrid(H.pdi, H.pdiDiv, grid);
  const signs = signsOnGrid(H, grid, tr);
  const { on, fires } = bottomFires(signs);
  const bots = troughs(tr, 12);
  const n = grid.length - 1;
  const graded = bots.map((b) => {
    const f = fires.find((j) => j >= b.i - 8 && j <= b.i + 13);
    return { date: iso(grid[b.i]), fall: b.fall, caught: f != null, lagWeeks: f != null ? f - b.i : null, signalDate: f != null ? iso(grid[f]) : null, abovelow: f != null ? (tr[f] / tr[b.i] - 1) * 100 : null };
  });
  const signals = fires.filter((i) => tr[i] != null).map((i) => {
    const after = (w) => (tr[i + w] != null ? (tr[i + w] / tr[i] - 1) * 100 : null);
    const worst = (() => { let m = 0; for (let j = i + 1; j <= Math.min(n, i + 26); j++) if (tr[j] != null) m = Math.min(m, (tr[j] / tr[i] - 1) * 100); return m; })();
    const nearBottom = bots.some((b) => i >= b.i - 8 && i <= b.i + 13);
    return { date: iso(grid[i]), after13: after(13), after26: after(26), after52: after(52), worstNext6m: worst, nearBottom, falseStart: !nearBottom && i + 26 <= n && worst <= -10 };
  });
  const keys = ['spread', 'vix', 'stress', 'thrust'];
  // ---- Stages: Calm → Falling → Washout → Bottom signal → Reversal confirmed ----
  const px = grid.map((t) => { const i = idxAt(H.pdi, t + 3 * DAY); return i >= 0 ? H.pdi[i].v : null; });
  const ma40 = px.map((_, i) => { const w = px.slice(Math.max(0, i - 39), i + 1).filter((x) => x != null); return w.length >= 38 ? w.reduce((a, b) => a + b, 0) / w.length : null; });
  const nSigns = (i) => keys.filter((k) => { for (let j = Math.max(0, i - BOTTOM_RULE.window + 1); j <= i; j++) if (signs[j][k]) return true; return false; }).length;
  const stageAt = (i) => {
    if (tr[i] == null) return null;
    const lastF = fires.filter((f) => f <= i).at(-1);
    const sinceF = lastF == null ? 999 : i - lastF;
    const dd = (tr[i] / hi(tr, i, 52) - 1) * 100;
    if (sinceF <= 26 && px[i] != null && ma40[i] != null && px[i] > ma40[i]) return 4;
    if (sinceF <= 13 || on[i]) return 3;
    if (dd <= -7 && nSigns(i) >= 1) return 2;
    if (dd <= -7) return 1;
    return 0;
  };
  const stages = grid.map((_, i) => stageAt(i));
  const stageStats = STAGES.map((st, k) => {
    const idx = stages.map((s, i) => (s === k && tr[i + 26] != null ? i : -1)).filter((i) => i >= 0);
    const r = idx.map((i) => (tr[i + 26] / tr[i] - 1) * 100);
    return { ...st, weeks: idx.length, avg26: r.length ? r.reduce((a, b) => a + b, 0) / r.length : null, upShare: r.length ? r.filter((x) => x > 0).length / r.length : null };
  });
  const stageNow = stages[n];
  let since = n; while (since > 0 && stages[since - 1] === stageNow) since--;
  const recentOn = (k) => { for (let j = Math.max(0, n - BOTTOM_RULE.window + 1); j <= n; j++) if (signs[j][k]) return iso(grid[j]); return null; };
  const today = keys.map((k) => ({ key: k, label: BOTTOM_RULE.signs[k].label, explain: BOTTOM_RULE.signs[k].explain, on: signs[n][k], recent: recentOn(k) }));
  const count = today.filter((x) => x.recent).length;
  const lastFire = fires.length ? fires.at(-1) : null;
  return {
    asOf: iso(grid[n]), count, active: on[n], firedRecently: lastFire != null && n - lastFire <= 13, lastSignal: lastFire != null ? iso(grid[lastFire]) : null,
    today, raw: signs[n].raw,
    stage: stageNow, stageName: STAGES[stageNow]?.name, stageSince: iso(grid[since]), stageStats,
    stageHistory: stages.slice(-104).map((x, i) => ({ d: iso(grid[n - 103 + i]), s: x })),
    drawdown: (tr[n] / hi(tr, n, 52) - 1) * 100, aboveTrend: px[n] != null && ma40[n] != null ? px[n] > ma40[n] : null, ma40: ma40[n], price: px[n], bottoms: graded, signals,
    summary: { bottoms: graded.length, caught: graded.filter((g) => g.caught).length, signals: signals.length, falseStarts: signals.filter((s) => s.falseStart).length,
      avg26: (() => { const v = signals.map((s) => s.after26).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; })() },
    rule: BOTTOM_RULE,
  };
}
