// Deterministic synthetic market data covering every series the agents read.
// Used only by tests; never shipped to the app.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const DAY = 864e5;

function walk(r, { start, end, step = 1, v0, vol, lo, hi, drift = 0, weekdays = true }) {
  const out = []; let v = v0;
  for (let t = start; t <= end; t += step * DAY) {
    const dow = new Date(t).getUTCDay();
    if (weekdays && step === 1 && (dow === 0 || dow === 6)) continue;
    v = Math.min(hi, Math.max(lo, v + drift + (r() - 0.5) * 2 * vol));
    out.push([iso(t), +v.toFixed(4)]);
  }
  return out;
}

export function makeData({ seed = 7, end = Date.UTC(2026, 11, 18), years = 3.2, shock = null } = {}) {
  const r = rng(seed); const start = end - years * 365 * DAY;
  const d = (v0, vol, lo, hi, o = {}) => walk(r, { start, end, v0, vol, lo, hi, ...o });
  const S = {
    oas: d(3.6, 0.04, 2.6, 9), hyYield: d(7.8, 0.05, 5, 13), y2: d(4.2, 0.03, 2, 6), y10: d(4.5, 0.03, 3, 6), ff: d(4.3, 0.005, 3.5, 5.5),
    vix: d(18, 0.8, 11, 45), vix3m: d(20, 0.5, 14, 40), spx: d(5500, 30, 4000, 7500), ccc: d(10, 0.1, 7, 20), bb: d(2.2, 0.03, 1.5, 5),
    igOas: d(0.95, 0.01, 0.7, 2), emOas: d(1.9, 0.02, 1.2, 4), real10: d(2.0, 0.03, 1, 3), be10: d(2.3, 0.02, 1.8, 2.8),
    sofr: d(4.2, 0.005, 3.5, 5.4), usd: d(120, 0.3, 110, 130), hyg: d(78, 0.25, 70, 84), bkln: d(21, 0.05, 20, 22),
    price: d(15, 0.12, 11, 19), nav: d(15.2, 0.05, 13, 17), move: d(95, 2, 60, 150), mbb: d(93, 0.3, 88, 98), banks: d(110, 1.2, 80, 140),
    b_JNK: d(95, 0.3, 88, 100), b_LQD: d(108, 0.4, 100, 115), hygVol: d(3e7, 3e6, 1e7, 8e7), pdiVol: d(1.5e6, 1e5, 5e5, 4e6),
    stlfsi: walk(r, { start, end, step: 7, v0: -0.5, vol: 0.1, lo: -1.5, hi: 3 }), nfci: walk(r, { start, end, step: 7, v0: -0.4, vol: 0.03, lo: -0.7, hi: 1 }),
    claims: walk(r, { start, end, step: 7, v0: 220000, vol: 6000, lo: 180000, hi: 400000 }), mort30: walk(r, { start, end, step: 7, v0: 6.5, vol: 0.05, lo: 5, hi: 8 }),
    sloos: walk(r, { start, end, step: 91, v0: 10, vol: 5, lo: -20, hi: 60 }), delinq: walk(r, { start, end, step: 91, v0: 1.2, vol: 0.05, lo: 0.8, hi: 3 }),
    mortDq: walk(r, { start, end, step: 91, v0: 1.8, vol: 0.05, lo: 1, hi: 4 }), creDq: walk(r, { start, end, step: 91, v0: 1.2, vol: 0.06, lo: 0.5, hi: 4 }),
    cardDq: walk(r, { start, end, step: 91, v0: 3.1, vol: 0.06, lo: 2, hi: 5 }), consDq: walk(r, { start, end, step: 91, v0: 2.7, vol: 0.05, lo: 2, hi: 4 }),
    homePx: walk(r, { start, end, step: 30, v0: 310, vol: 1, lo: 280, hi: 360, drift: 0.3 }), unrate: walk(r, { start, end, step: 30, v0: 4.1, vol: 0.05, lo: 3.4, hi: 6 }),
    cpi: walk(r, { start, end, step: 30, v0: 310, vol: 0.4, lo: 300, hi: 340, drift: 0.6 }), sahm: walk(r, { start, end, step: 30, v0: 0.2, vol: 0.05, lo: 0, hi: 1 }),
    pdiDiv: walk(r, { start, end, step: 30, v0: 0.2205, vol: 0, lo: 0.2205, hi: 0.2205 }),
  };
  if (shock) { // apply a spread shock over the last `days`
    const n = S.oas.length; for (let i = n - shock.days; i < n; i++) { const k = (i - (n - shock.days)) / shock.days; S.oas[i][1] += shock.oas * k; S.ccc[i][1] += shock.ccc * k; S.hyYield[i][1] += shock.oas * k; }
  }
  const sources = Object.fromEntries(Object.keys(S).map((k) => [k, { ok: true, source: 'synthetic', last: S[k].at(-1)[0] }]));
  return { generatedAt: iso(end), series: S, sources, news: [{ source: 'Federal Reserve', kind: 'fact', category: 'Monetary Policy', title: 'FOMC statement', date: iso(end - 5 * DAY) }] };
}

export function makeHistory({ seed = 11, end = Date.UTC(2026, 11, 18) } = {}) {
  const r = rng(seed); const start = Date.UTC(2006, 0, 6);
  const w = (v0, vol, lo, hi, o = {}) => walk(r, { start, end, step: 7, v0, vol, lo, hi, ...o });
  const H = { baa: w(1.8, 0.08, 1.2, 6), vix: w(15, 1.5, 9, 80), y2: w(4.5, 0.08, 0.1, 5.5), y10: w(4.6, 0.07, 0.6, 5.2), ff: w(4.5, 0.05, 0, 5.4), stlfsi: w(-0.3, 0.15, -1.5, 5), sloos: walk(r, { start, end, step: 91, v0: 5, vol: 10, lo: -30, hi: 80 }), delinq: walk(r, { start, end, step: 91, v0: 1.5, vol: 0.1, lo: 0.8, hi: 4.5 }), sahm: walk(r, { start, end, step: 30, v0: 0.1, vol: 0.08, lo: -0.2, hi: 4 }), hyg: walk(r, { start: Date.UTC(2007, 3, 13), end, step: 7, v0: 100, vol: 1.2, lo: 45, hi: 110 }), pdi: walk(r, { start: Date.UTC(2012, 4, 25), end, step: 7, v0: 25, vol: 0.4, lo: 9, hi: 32 }) };
  return { series: H, sources: Object.fromEntries(Object.keys(H).map((k) => [k, { ok: true, source: 'synthetic' }])) };
}
