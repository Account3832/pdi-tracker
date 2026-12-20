// ---------------------------------------------------------------------------
// Helper agents: Signal Conflict Detector, Early Warning, Historical Pattern
// Recognition and the Skeptic. They run independently like the specialists
// (each on its own data), and the Conflict Detector and Skeptic also play a
// big part in the challenge round.
// ---------------------------------------------------------------------------
import { clamp, mean, std, bp, pc, longDate } from './lib.js';
import { DAY, idxAt } from './store.js';
import { FUND_FACTS, daysSince } from './facts.js';

const sgn = (x, th) => (x == null ? 0 : x > th ? 1 : x < -th ? -1 : 0);
function builder() {
  const r = { steps: [], findings: [], missing: [], ev: {} };
  return {
    r,
    step(q, a, sign = 0) { r.steps.push({ q, a, sign }); },
    fact(text, sign = 0) { r.findings.push({ text, sign, kind: 'fact' }); },
    est(text, sign = 0) { r.findings.push({ text, sign, kind: 'estimate' }); },
    miss(text) { r.missing.push(text); r.findings.push({ text, sign: 0, kind: 'missing' }); },
    done(o) { return { ...r, ...o }; },
  };
}

// ---------------------------------------------------------------------------
// Historical pattern engine (also used by the backtest). Weekly features built
// only from data published by each date.
// ---------------------------------------------------------------------------
export const EPISODES = [
  { key: 'gfc', name: '2008 financial crisis', from: '2007-06-01', to: '2009-12-31' },
  { key: 'euro', name: '2011 European debt crisis', from: '2011-04-01', to: '2012-03-31' },
  { key: 'hy16', name: '2015–16 high-yield / energy stress', from: '2015-05-01', to: '2016-06-30' },
  { key: 'q418', name: '2018 credit selloff', from: '2018-09-01', to: '2019-03-31' },
  { key: 'covid', name: '2020 COVID shock', from: '2020-01-15', to: '2020-09-30' },
  { key: 'y2022', name: '2022 bond market selloff', from: '2022-01-01', to: '2023-03-31' },
];
export const FEATURES = [
  ['baa', 'Baa credit spread'], ['baa13', 'Spread change, 13 wks'], ['vix', 'VIX'], ['dd', 'HYG drawdown from 1-yr high'],
  ['r13', 'HYG return, 13 wks'], ['y2c', '2Y change, 13 wks'], ['curve', '10Y − 2Y'], ['stlfsi', 'Financial stress index'],
];

function lastAt(s, t) { const i = idxAt(s, t); return i < 0 ? null : s[i]; }
function valAgo(s, t, days) { const x = lastAt(s, t - days * DAY); return x && t - days * DAY - x.t < 20 * DAY ? x.v : null; }

// Feature vector as of time t, using the long-history series (H = prepared store.H)
export function featuresAt(H, t) {
  const g = (k) => { const x = H[k] && lastAt(H[k], t); return x && t - x.t < 30 * DAY ? x.v : null; };
  const hy = H.hyg;
  let dd = null, r13 = null;
  if (hy) {
    const i = idxAt(hy, t);
    if (i > 52) {
      let mx = 0; for (let j = i - 52; j <= i; j++) mx = Math.max(mx, hy[j].v);
      dd = (hy[i].v / mx - 1) * 100;
      const a = valAgo(hy, t, 91); r13 = a ? (hy[i].v / a - 1) * 100 : null;
    }
  }
  const baa = g('baa'), baaA = H.baa ? valAgo(H.baa, t, 91) : null;
  const y2 = g('y2'), y2A = H.y2 ? valAgo(H.y2, t, 91) : null, y10 = g('y10');
  return {
    baa, baa13: baa != null && baaA != null ? baa - baaA : null, vix: g('vix'), dd, r13,
    y2c: y2 != null && y2A != null ? y2 - y2A : null, curve: y10 != null && y2 != null ? y10 - y2 : null, stlfsi: g('stlfsi'),
  };
}

// Weekly grid of feature vectors from the start of HYG history up to t
export function featureGrid(H, tEnd) {
  if (!H.hyg) return [];
  const out = [];
  const start = H.hyg[0].t + 60 * 7 * DAY;
  for (let t = start; t <= tEnd; t += 7 * DAY) out.push({ t, f: featuresAt(H, t) });
  return out;
}

function fwdReturn(s, t, days) {
  if (!s) return null;
  const a = lastAt(s, t), b = lastAt(s, t + days * DAY);
  if (!a || !b || b.t < t + (days - 10) * DAY) return null;
  return (b.v / a.v - 1) * 100;
}

// Nearest historical analogs to the state at time t, using only data known at t.
export function analogs(H, t, k = 5) {
  const grid = featureGrid(H, t);
  if (grid.length < 120) return null;
  const now = featuresAt(H, t);
  const keys = FEATURES.map(([key]) => key).filter((key) => now[key] != null);
  // Standardize with statistics from data up to t only
  const stat = {};
  for (const key of keys) {
    const vals = grid.map((g) => g.f[key]).filter((x) => x != null);
    stat[key] = { m: mean(vals), s: std(vals) || 1 };
  }
  const z = (f, key) => (f[key] - stat[key].m) / stat[key].s;
  const dist = (f) => {
    let d = 0, n = 0;
    for (const key of keys) if (f[key] != null) { d += (z(f, key) - z(now, key)) ** 2; n++; }
    return n >= keys.length - 1 ? Math.sqrt(d / n) : null;
  };
  // Candidates must be old enough that their 26-week outcome was already known at t
  const cands = grid.filter((g) => g.t <= t - 365 * DAY).map((g) => ({ ...g, d: dist(g.f) })).filter((g) => g.d != null).sort((a, b) => a.d - b.d);
  const picked = [];
  for (const c of cands) {
    if (picked.every((p) => Math.abs(p.t - c.t) > 10 * 7 * DAY)) picked.push(c);
    if (picked.length >= k) break;
  }
  const outcome = (c) => ({
    date: new Date(c.t).toISOString().slice(0, 10), distance: c.d,
    similarity: Math.round(100 * Math.exp(-c.d)),
    hyg13: fwdReturn(H.hyg, c.t, 91), hyg26: fwdReturn(H.hyg, c.t, 182), hyg52: c.t + 365 * DAY <= t ? fwdReturn(H.hyg, c.t, 365) : null,
    pdi26: H.pdi && c.t >= H.pdi[0].t ? fwdReturn(H.pdi, c.t, 182) : null,
    features: c.f,
  });
  // Each named episode's bottom (lowest HYG week inside its window, known only after the fact)
  const eps = EPISODES.map((e) => {
    const a = new Date(e.from + 'T00:00:00Z').getTime(), b = new Date(e.to + 'T00:00:00Z').getTime();
    if (b > t) return { ...e, available: false };
    const inWin = grid.filter((g) => g.t >= a && g.t <= b);
    if (!inWin.length) return { ...e, available: false };
    const hyIn = H.hyg.filter((x) => x.t >= a && x.t <= b);
    const trough = hyIn.reduce((m, x) => (x.v < m.v ? x : m), hyIn[0]);
    const g = inWin.reduce((m, x) => (Math.abs(x.t - trough.t) < Math.abs(m.t - trough.t) ? x : m), inWin[0]);
    const d = dist(g.f);
    return { ...e, available: d != null, trough: new Date(trough.t).toISOString().slice(0, 10), similarity: d != null ? Math.round(100 * Math.exp(-d)) : null, features: g.f };
  });
  return { now, keys, stat, analogs: picked.map(outcome), episodes: eps };
}

export const HELPERS = [
  // ---------------------------------------------------------------- Conflicts
  {
    id: 'conflicts', n: 13, name: 'Signal conflict detector', short: 'Conflicts', helper: true,
    perspective: 'Hunts for places where the price says one thing and the fundamentals say another.',
    uses: ['price', 'nav', 'oas', 'igOas', 'spx', 'ccc', 'bb', 'hyg', 'pdiDiv'],
    group: null, cluster: 'meta', reliability: 0.5,
    run(v) {
      const b = builder();
      const list = [];
      const pairs = [
        ['PDI price vs junk-bond spreads', v.pctChange('price', 28), -(v.change('oas', 28) ?? 0) * 10, 'PDI’s price is rising while spreads widen: the market may be ignoring credit risk.', 'PDI’s price is falling while spreads narrow: selling looks specific to PDI (payout worries or tax-loss selling).'],
        ['PDI NAV vs junk-bond spreads', (v.pctChange('nav', 28) ?? 0) + 1.5, -(v.change('oas', 28) ?? 0) * 10, 'The holdings are gaining while junk spreads widen: PIMCO’s non-junk assets may be carrying it.', 'The holdings are losing value while junk spreads narrow: problems are inside PDI’s own book (mortgages, loans or hedges).'],
        ['Stocks vs credit', v.pctChange('spx', 28), -(v.change('oas', 28) ?? 0) * 10, 'Stocks are rising while credit weakens. Credit has historically turned first, so this is a caution flag.', 'Credit is improving while stocks fall: credit may be leading a recovery.'],
        ['Junk vs investment grade', -(v.change('oas', 28) ?? 0) * 10, -(v.change('igOas', 28) ?? 0) * 25, 'Junk spreads are narrowing while investment-grade spreads widen: unusual, and hard to sustain.', 'Junk is weakening while investment grade holds: stress is confined to risky borrowers.'],
        ['PDI price vs NAV', v.pctChange('price', 28), (v.pctChange('nav', 28) ?? 0) + 1.5, 'Price is outrunning the holdings: the discount is closing on sentiment, not on asset values.', 'The holdings are fine but the price is sliding: sentiment, not the portfolio, is driving it.'],
      ];
      for (const [name, a, c, upDown, downUp] of pairs) {
        if (a == null || c == null) continue;
        const sa = sgn(a, 1), sc = sgn(c, 1);
        if (sa && sc && sa !== sc) list.push({ name, text: sa > 0 ? upDown : downUp, severity: Math.min(3, Math.round((Math.abs(a) + Math.abs(c)) / 3)) });
      }
      list.forEach((c) => b.step(`Conflict: ${c.name}`, c.text, -1));
      if (!list.length) b.step('Do prices and fundamentals agree?', 'Yes: no meaningful price-versus-fundamentals conflicts over the past 4 weeks.', 1);
      Object.assign(b.r.ev, { conflicts: list });
      return b.done({ score: null, reversal: null, direction: 0, conflicts: list, headline: list.length ? `${list.length} conflict${list.length > 1 ? 's' : ''} between prices and fundamentals: ${list.map((c) => c.name.toLowerCase()).join('; ')}. Conflicts lower the chief’s confidence until they resolve.` : 'Prices and fundamentals tell the same story right now.' });
    },
  },

  // ------------------------------------------------------------ Early warning
  {
    id: 'early', n: 14, name: 'Early warning agent', short: 'Early warning', helper: true,
    perspective: 'Looks for small changes that tend to show up before damage reaches PDI’s NAV.',
    uses: ['ccc', 'bb', 'vix', 'vix3m', 'bkln', 'hyg', 'emOas', 'move', 'igOas', 'banks', 'claims', 'stlfsi', 'price', 'nav', 'sloos'],
    group: null, cluster: 'early', reliability: 0.6,
    run(v) {
      const b = builder();
      const W = [];
      const chk = (cond, name, text) => { if (cond == null) return; b.step(name, text, cond ? -1 : 1); if (cond) W.push({ name, text }); };
      const gap = (k1, k2, days) => { const a = v.at(k1), c = v.at(k2), a0 = v.ago(k1, days), c0 = v.ago(k2, days); return a && c && a0 && c0 ? (a.v - c.v) - (a0.v - c0.v) : null; };
      const q = gap('ccc', 'bb', 28), qPrev = (() => { const a = v.ago('ccc', 28), c = v.ago('bb', 28), a0 = v.ago('ccc', 56), c0 = v.ago('bb', 56); return a && c && a0 && c0 ? (a.v - c.v) - (a0.v - c0.v) : null; })();
      chk(q == null ? null : q > 0.3 && q > (qPrev ?? 0), 'Are the riskiest bonds falling faster than safer junk bonds?', q == null ? '' : `The gap between the riskiest (CCC) and safest (BB) junk-bond spreads changed ${bp(q)} in 4 weeks (the 4 weeks before: ${bp(qPrev)}). A widening gap means investors are dumping the weakest borrowers first.`);
      const vx = v.at('vix'), v3 = v.at('vix3m');
      chk(vx && v3 ? vx.v / v3.v > 0.98 : null, 'Is short-term fear higher than longer-term fear?', vx && v3 ? `Fear about the next month (VIX) divided by fear about the next 3 months (VIX3M) is ${(vx.v / v3.v).toFixed(2)}. Near or above 1 means investors are more scared about right now, which often comes with selloffs.` : '');
      const lb = v.pctChange('bkln', 28), hb = v.pctChange('hyg', 28);
      chk(lb != null && hb != null ? lb < hb - 1 : null, 'Loans lagging bonds?', `Loan ETF ${pc(lb)} vs junk ETF ${pc(hb)}.`);
      const em = v.change('emOas', 28);
      chk(em == null ? null : em > 0.3, 'Emerging-market credit cracking?', `EM corporate spread ${bp(em)}.`);
      const mv = v.pctChange('move', 28);
      chk(mv == null ? null : mv > 20, 'Are interest rates suddenly swinging more?', `The MOVE index (how wildly bond rates are moving) changed ${pc(mv)} in 4 weeks.`);
      const ig = v.change('igOas', 28);
      chk(ig == null ? null : ig > 0.1, 'Investment-grade spreads widening?', `IG spread ${bp(ig)}.`);
      const bk = v.pctChange('banks', 28);
      chk(bk == null ? null : bk < -8, 'Bank stocks sliding?', `Bank index ${pc(bk)}.`);
      const c4 = v.mean('claims', 28), c26 = v.mean('claims', 182);
      chk(c4 && c26 ? c4 > c26 * 1.1 : null, 'Layoffs rising?', c4 && c26 ? `Claims ${pc((c4 / c26 - 1) * 100)} vs 6-month average.` : '');
      const st = v.change('stlfsi', 35);
      chk(st == null ? null : st > 0.4, 'Is financial stress building?', `The St. Louis Fed stress index (0 = normal strain in markets) changed ${st >= 0 ? '+' : ''}${st?.toFixed(2)} in 5 weeks.`);
      const p = v.pctChange('price', 28), n = v.pctChange('nav', 28);
      chk(p != null && n != null ? p < n - 2.5 : null, 'PDI’s price falling ahead of its NAV?', `Price ${pc(p)} vs NAV ${pc(n)}: the market may be pricing trouble the NAV hasn’t shown yet.`);
      const sl = v.at('sloos'), sl0 = v.ago('sloos', 95, 140);
      chk(sl && sl0 ? sl.v > sl0.v + 8 : null, 'Are banks making it harder to borrow?', sl && sl0 ? `In the Fed’s survey of bank loan officers, ${sl.v.toFixed(0)}% more banks are tightening lending rules than loosening them (previous survey: ${sl0.v.toFixed(0)}%).` : '');
      const tested = b.r.steps.length;
      Object.assign(b.r.ev, { warnings: W, tested });
      const share = tested ? W.length / tested : 0;
      return b.done({ score: Math.round(clamp(100 - share * 160, 0, 100)), reversal: clamp(0.35 - share * 1.5, 0, 0.35), direction: W.length >= 3 ? -1 : W.length === 0 ? 1 : 0, warnings: W, headline: W.length ? `${W.length} of ${tested} early-warning checks are flashing: ${W.map((w) => w.name.replace('?', '').toLowerCase()).join('; ')}.` : `None of ${tested} early-warning checks is flashing.` });
    },
  },

  // ------------------------------------------------------- Historical pattern
  {
    id: 'pattern', n: 15, name: 'Historical pattern recognition', short: 'History', helper: true,
    perspective: 'Asks “when did conditions last look like this, and what happened next?”, using only what was known at each past date.',
    uses: ['H:baa', 'H:vix', 'H:y2', 'H:y10', 'H:stlfsi', 'H:hyg', 'H:pdi'],
    group: null, cluster: 'history', reliability: 0.4,
    run(v, ctx) {
      const b = builder();
      if (!ctx.H?.hyg) return b.done({ score: null, reversal: null, direction: 0, headline: 'Long history is loading or unavailable.', pattern: null });
      ['baa', 'vix', 'y2', 'y10', 'stlfsi', 'hyg', 'pdi'].forEach((k) => v.hRows(k)); // declare reads
      const A = analogs(ctx.H, v.t);
      if (!A) return b.done({ score: null, reversal: null, direction: 0, headline: 'Not enough history.', pattern: null });
      const fw = A.analogs.map((a) => a.hyg26).filter((x) => x != null);
      const med = fw.length ? [...fw].sort((a, z) => a - z)[Math.floor(fw.length / 2)] : null;
      const pos = fw.filter((x) => x > 0).length;
      b.step('When did conditions last look like this?', A.analogs.map((a) => `${longDate(a.date)} (similarity ${a.similarity})`).join('; ') + '.', 0);
      b.step('What happened next?', fw.length ? `Junk bonds (HYG, price only) were ${pos} of ${fw.length} times higher 6 months later; median ${pc(med)}.` : 'Outcomes unavailable.', sgn(med, 1));
      const best = A.episodes.filter((e) => e.available).sort((a, z) => z.similarity - a.similarity)[0];
      if (best) b.step('How close are we to a past crisis bottom?', `Closest named bottom: ${best.name} (${longDate(best.trough)}), similarity ${best.similarity}/100. ${best.similarity >= 60 ? 'Conditions resemble a crisis low.' : 'Conditions do not resemble a crisis low.'}`, 0);
      b.est('Similarity is a distance measure across 8 indicators, not a probability. PDI only exists since May 2012, so 2008 and 2011 are judged on junk-bond ETFs and spreads.', 0);
      Object.assign(b.r.ev, { median: med, pos, n: fw.length, closest: best });
      return b.done({ score: null, reversal: fw.length ? clamp(pos / fw.length * 0.8 + (best?.similarity >= 60 ? 0.2 : 0), 0, 1) : null, direction: sgn(med, 2), pattern: A, headline: `Today looks most like ${A.analogs.slice(0, 3).map((a) => longDate(a.date)).join('; ')}. After those dates junk bonds were higher 6 months later ${pos} of ${fw.length} times (median ${pc(med)}).${best ? ` Closest crisis bottom: ${best.name}, similarity ${best.similarity}/100.` : ''}` });
    },
  },

  // ------------------------------------------------------------------ Skeptic
  {
    id: 'skeptic', n: 16, name: 'Skeptic', short: 'Skeptic', helper: true,
    perspective: 'Tests whether a market move is a real, broad credit problem (or a real recovery) rather than noise.',
    uses: ['igOas', 'stlfsi', 'claims', 'banks', 'vix', 'vix3m', 'oas', 'hyg', 'bkln', 'emOas'],
    group: null, cluster: 'skeptic', reliability: 0.55,
    run(v) {
      const b = builder();
      // Breadth across credit funds (above 50-day average)
      const tests = [];
      const t = (name, broad, text) => { if (broad == null) return; tests.push({ name, broad }); b.step(name, text, broad ? -1 : 1); };
      const ig = v.change('igOas', 28); t('Is investment grade confirming?', ig == null ? null : ig > 0.08, `IG spread ${bp(ig)} in 4 weeks.`);
      const st = v.at('stlfsi'); t('Is the financial system stressed?', st ? st.v > 0.5 : null, st ? `The St. Louis Fed stress index is ${st.v.toFixed(2)} (0 = normal; above 0.5 = clearly stressed).` : '');
      const c4 = v.mean('claims', 28), c26 = v.mean('claims', 182); t('Is the job market cracking?', c4 && c26 ? c4 > c26 * 1.1 : null, c4 && c26 ? `Claims ${pc((c4 / c26 - 1) * 100)} vs 6-month average.` : '');
      const bk = v.pctChange('banks', 28); t('Are banks wobbling?', bk == null ? null : bk < -8, `Bank stocks ${pc(bk)}.`);
      const vx = v.at('vix'), v3 = v.at('vix3m'); t('Is fear acute?', vx && v3 ? vx.v / v3.v > 1 || vx.v > 28 : null, vx ? `The stock market’s fear gauge (VIX) is ${vx.v.toFixed(1)} (under 20 calm, over 30 panic)${v3 ? `; short-term vs 3-month fear ratio ${(vx.v / v3.v).toFixed(2)} (above 1 = panic now)` : ''}.` : '');
      const em = v.change('emOas', 28); t('Is it global?', em == null ? null : em > 0.3, `EM corporate spread ${bp(em)}.`);
      const broadN = tests.filter((x) => x.broad).length;
      const broad = tests.length ? broadN / tests.length >= 0.5 : null;
      const dS = v.change('oas', 28);
      const moving = dS != null && dS > 0.1;
      Object.assign(b.r.ev, { broad, broadN, tested: tests.length, dS });
      return b.done({
        score: null, reversal: broad === false && moving ? 0.3 : broad === false ? 0.35 : 0.05, direction: broad ? -1 : 0, broad,
        headline: moving
          ? broad ? `This looks like a broad credit problem: ${broadN} of ${tests.length} independent checks outside junk bonds confirm stress.` : `Junk spreads are widening, but only ${broadN} of ${tests.length} checks outside junk bonds confirm stress, so the evidence does not yet point to a broad credit problem.`
          : broad ? `Spreads are calm, yet ${broadN} of ${tests.length} wider checks show stress: watch for credit to catch up.` : `No broad credit problem: ${broadN} of ${tests.length} wider stress checks are flashing.`,
      });
    },
  },
];

// ---------------------------------------------------------------------------
// Agents added after the external review: they check the evidence itself.
// ---------------------------------------------------------------------------
export const KEY_FIGURES = { price: 'PDI price', nav: 'PDI NAV', oas: 'Junk spread', hyYield: 'Junk yield', y2: '2-year rate', y10: '10-year rate', vix: 'VIX', sofr: 'SOFR', ccc: 'CCC spread', bb: 'BB spread', igOas: 'Investment-grade spread' };
const bizDaysBetween = (a, b) => { let n = 0; for (let t = a + 864e5; t <= b; t += 864e5) { const d = new Date(t).getUTCDay(); if (d && d !== 6) n++; } return n; };

export function figureStatus(q, k) {
  const src = q.sources?.[k], chk = q.checks?.[k], an = q.anomalies?.[k];
  if (!src || !src.ok) return { status: 'failed', note: src?.error || 'not downloaded' };
  const lastT = src.last ? new Date(src.last + 'T00:00:00Z').getTime() : null;
  const genT = q.generatedAt ? new Date(q.generatedAt).getTime() : Date.now();
  const age = lastT ? bizDaysBetween(lastT, genT) : null;
  if (src.carried) return { status: 'stale', note: `today’s download failed; showing data last retrieved ${src.retrievedAt ? src.retrievedAt.slice(0, 10) : 'earlier'}`, age };
  if (age != null && age > 4) return { status: 'stale', note: `latest reading is ${age} business days old`, age };
  if (chk?.status === 'conflict') return { status: 'conflict', note: `differs from ${chk.with}${chk.diff != null ? ` by ${chk.diff}${chk.unit === '%' ? '%' : ''}` : ''}`, age };
  if (an) return { status: 'abnormal', note: `unusually large move (${an.change}) on ${an.date}; check before relying on it`, age };
  if (chk?.status === 'verified' || chk?.status === 'consistent') return { status: 'verified', note: `matches ${chk.with}`, age };
  return { status: 'single source', note: 'no independent second source checked', age };
}

HELPERS.push(
  {
    id: 'quality', n: 17, name: 'Data quality auditor', short: 'Data quality', helper: true,
    perspective: 'Trusts nothing until it is checked: are the numbers fresh, do they match a second source, and are the hand-entered PIMCO figures up to date?',
    uses: [], group: null, cluster: null, reliability: 0.8,
    run(v, ctx) {
      const b = builder();
      const q = ctx.quality;
      if (!q) return b.done({ score: null, reversal: null, direction: 0, headline: 'No data-quality information available.' });
      const st = Object.fromEntries(Object.keys(KEY_FIGURES).map((k) => [k, figureStatus(q, k)]));
      const by = (s) => Object.entries(st).filter(([, x]) => x.status === s).map(([k]) => KEY_FIGURES[k]);
      const ver = by('verified'), single = by('single source'), stale = by('stale'), conf = by('conflict'), abn = by('abnormal'), failed = by('failed');
      b.step('Are today’s key numbers fresh?', stale.length || failed.length ? `Not all: ${[...stale, ...failed].join(', ')} ${stale.length + failed.length === 1 ? 'is' : 'are'} stale or missing.` : 'Yes: every key figure updated on the latest market day.', stale.length || failed.length ? -1 : 1);
      b.step('Do they match a second, independent source?', `${ver.length} checked and matching (${ver.join(', ') || 'none'}). ${conf.length ? `Conflicts: ${conf.join(', ')}.` : 'No conflicts.'} ${single.length ? `${single.length} come from a single source with no free second source to check against (${single.join(', ')}).` : ''}`, conf.length ? -1 : 0);
      b.step('Any suspicious jumps?', abn.length ? `${abn.join(', ')} moved far more than usual in one day; this could be real news or a data error.` : 'No unusually large one-day moves.', abn.length ? -1 : 0);
      const manual = [
        ['Payout coverage (PIMCO income report)', FUND_FACTS.unii.asOf, 45],
        ['Holdings mix (annual report)', FUND_FACTS.allocation.asOf, 200],
        ['Leverage', FUND_FACTS.leverage.asOf, 45],
      ].map(([name, d, limit]) => ({ name, d, age: daysSince(d, v.t), limit }));
      const old = manual.filter((m) => m.age > m.limit);
      b.step('Are the hand-entered PIMCO figures current?', manual.map((m) => `${m.name}: as of ${m.d} (${m.age} days ago${m.age > m.limit ? ', due for an update' : ''})`).join('; ') + '.', old.length ? -1 : 0);
      const bad = new Set(Object.entries(st).filter(([, x]) => ['stale', 'conflict', 'abnormal', 'failed'].includes(x.status)).map(([k]) => k));
      Object.assign(b.r.ev, { status: st, bad: [...bad], oldManual: old });
      const score = Math.round(100 * (ver.length + 0.7 * single.length) / Object.keys(KEY_FIGURES).length) - 10 * old.length;
      return b.done({ score: Math.max(0, score), reversal: null, direction: 0, headline: `${ver.length} of ${Object.keys(KEY_FIGURES).length} key figures are confirmed by a second source, ${single.length} rely on one source${stale.length + failed.length ? `, and ${stale.length + failed.length} are stale or missing` : ''}${conf.length ? `; ${conf.length} conflict with another source` : ''}. ${old.length ? `${old.length} hand-entered PIMCO figure${old.length > 1 ? 's are' : ' is'} out of date.` : 'Hand-entered PIMCO figures are current.'}` });
    },
  },
  {
    id: 'referee', n: 18, name: 'Track-record referee', short: 'Referee', helper: true,
    perspective: 'Judges agents by results, not arguments: how often each one’s past calls matched what PDI actually did next.',
    uses: [], group: null, cluster: null, reliability: 0.6,
    run(v, ctx) {
      const b = builder();
      const ev = ctx.evaluation;
      if (!ev?.agentRecords) return b.done({ score: null, reversal: null, direction: 0, headline: 'No track record has been computed yet.' });
      const rec = ev.agentRecords.filter((r) => r.hitRate != null);
      const good = rec.filter((r) => r.hitRate >= 0.55).sort((a, z) => z.hitRate - a.hitRate);
      const poor = rec.filter((r) => r.hitRate < 0.45).sort((a, z) => a.hitRate - z.hitRate);
      const nm = (id) => ctx.names?.[id] || id;
      b.step('Whose past calls held up?', good.length ? good.map((r) => `${nm(r.id)} ${Math.round(r.hitRate * 100)}% of ${r.calls}`).join('; ') + '.' : 'No agent was right clearly more than half the time.', 0);
      b.step('Whose did not?', poor.length ? poor.map((r) => `${nm(r.id)} ${Math.round(r.hitRate * 100)}% of ${r.calls}`).join('; ') + '. Their conclusions are discounted.' : 'No agent was clearly worse than a coin flip.', 0);
      const ab = (ev.ablation || []).filter((x) => x.effect != null);
      const helps = ab.filter((x) => x.effect > 0.02).map((x) => nm(x.id)), hurts = ab.filter((x) => x.effect < -0.02).map((x) => nm(x.id));
      if (ab.length) b.step('Does each agent improve the final call?', `Removing ${helps.join(', ') || 'no agent'} made the call less accurate (they add value); removing ${hurts.join(', ') || 'no agent'} made it more accurate (they add noise).`, 0);
      b.est(`Based on a replay of ${ev.replay?.weeks || '?'} weekly calls from ${ev.replay?.from || '?'} to ${ev.replay?.to || '?'}. This period was seen while the rules were designed, so it is a sanity check, not proof.`, 0);
      Object.assign(b.r.ev, { poor: poor.map((r) => r.id), hurts: ab.filter((x) => x.effect < -0.02).map((x) => x.id), records: rec });
      return b.done({ score: null, reversal: null, direction: 0, headline: `${good.length} agent${good.length === 1 ? ' has' : 's have'} a better-than-even record and ${poor.length} worse-than-even over the replay period; the poor performers’ conclusions are given less weight.` });
    },
  },
  {
    id: 'baserate', n: 19, name: 'Outside view (base rates)', short: 'Base rates', helper: true,
    perspective: 'Before any story, asks how often PDI has actually beaten cash from situations like today, using only past data.',
    uses: ['price', 'nav', 'pdiDiv', 'sofr'], group: null, cluster: 'baserate', reliability: 0.45,
    run(v) {
      const b = builder();
      const P = v.rows('price', 2000), N = new Map(v.rows('nav', 2000).map((x) => [x.d, x.v]));
      const D = v.rows('pdiDiv', 400), R = v.rows('sofr', 2000);
      const H = 60;
      if (P.length < H + 260) return b.done({ score: null, reversal: null, direction: 0, headline: 'Not enough price history for base rates.' });
      // cumulative distributions by price index
      let di = 0, cum = 0; const cumDiv = P.map((p) => { while (di < D.length && D[di].t <= p.t) cum += D[di++].v; return cum; });
      const sofrAt = (t) => { let j = R.length - 1; while (j > 0 && R[j].t > t) j--; return R[j]?.v ?? 4; };
      const prem = P.map((p) => (N.has(p.d) ? (p.v / N.get(p.d) - 1) * 100 : null));
      const zAt = (i) => { const w = prem.slice(Math.max(0, i - 251), i + 1).filter((x) => x != null); if (w.length < 100 || prem[i] == null) return null; const m = mean(w), s = std(w) || 1; return (prem[i] - m) / s; };
      const out = [];
      for (let i = 260; i + H < P.length; i++) {
        const tr = ((P[i + H].v + cumDiv[i + H] - cumDiv[i]) / P[i].v - 1) * 100;
        const cash = ((1 + sofrAt(P[i].t) / 100) ** (H / 252) - 1) * 100;
        out.push({ z: zAt(i), beat: tr > cash });
      }
      if (out.length < 20) return b.done({ score: null, reversal: null, direction: 0, headline: 'Not enough price history for base rates.' });
      const base = out.filter((x) => x.beat).length / out.length;
      const zNow = zAt(P.length - 1);
      const sim = zNow == null ? [] : out.filter((x) => x.z != null && Math.abs(x.z - zNow) <= 0.75);
      const cond = sim.length ? sim.filter((x) => x.beat).length / sim.length : null;
      b.step('How often has PDI beaten cash over 60 trading days?', `${Math.round(base * 100)}% of the time (${out.length} starting days, price plus distributions vs SOFR). Any forecast should beat this simple base rate.`, 0);
      if (cond != null) b.step('And from a discount as unusual as today’s?', `When PDI’s discount was similarly far from its 1-year norm (z within ±0.75 of today’s ${zNow.toFixed(1)}), it beat cash ${Math.round(cond * 100)}% of the time (${sim.length} days, overlapping periods, so fewer independent cases than it looks).`, cond > base + 0.1 ? 1 : cond < base - 0.1 ? -1 : 0);
      b.est('Base rates describe the past mix of conditions; they do not know about today’s news.', 0);
      const r = cond ?? base;
      Object.assign(b.r.ev, { base, cond, n: sim.length, zNow });
      return b.done({ score: null, reversal: Math.max(0, Math.min(1, (r - 0.3) / 0.5)), direction: r > 0.62 ? 1 : r < 0.42 ? -1 : 0, headline: `Outside view: PDI has beaten cash over 60 trading days ${Math.round(base * 100)}% of the time${cond != null ? `, and ${Math.round(cond * 100)}% of the time from a discount like today’s (${sim.length} days)` : ''}. Calls that disagree with this need strong evidence.` });
    },
  },
);
