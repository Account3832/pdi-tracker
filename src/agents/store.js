// ---------------------------------------------------------------------------
// Shared, point-in-time data store.
//
// Every agent reads market data through this store, so they all see the same
// observations. Two rules keep history honest:
//   1. Release lags: a value only becomes visible on the date it was actually
//      published (FRED dates quarterly data to the start of the quarter, which
//      is months before anyone could see it).
//   2. `asOf(t)` views: an agent run "as of" a past date can only read data
//      published on or before that date, so backtests can't peek ahead.
//
// Agents get a restricted view (`forAgent`) that only exposes the series they
// declare. That keeps each agent's investigation independent: one agent cannot
// quietly lean on another's evidence.
// ---------------------------------------------------------------------------
export const DAY = 864e5;
export const T = (d) => new Date(d + 'T00:00:00Z').getTime();
export const iso = (t) => new Date(t).toISOString().slice(0, 10);

// Days between the date FRED stamps on an observation and when it is published
export const LAGS = {
  sloos: 40, delinq: 135, mortDq: 135, creDq: 135, cardDq: 135, consDq: 135, homePx: 90,
  stlfsi: 7, nfci: 5, unrate: 35, cpi: 45, sahm: 35, claims: 5,
};
// How often each series normally updates (days) — used to flag stale data
export const FREQ = {
  sloos: 100, delinq: 100, mortDq: 100, creDq: 100, cardDq: 100, consDq: 100, homePx: 35,
  stlfsi: 7, nfci: 7, unrate: 35, cpi: 35, sahm: 35, claims: 7, mort30: 7, usd: 7, pdiDiv: 35,
};
export const LABELS = {
  oas: 'HY spread (ICE BofA OAS)', hyYield: 'HY effective yield', y2: '2Y Treasury', y10: '10Y Treasury', ff: 'Fed funds',
  vix: 'VIX', vix3m: '3-month VIX', spx: 'S&P 500', ccc: 'CCC spread', bb: 'BB spread', igOas: 'Investment-grade spread',
  stlfsi: 'St. Louis Fed stress index', nfci: 'Chicago Fed conditions index', sloos: 'Bank lending survey', delinq: 'Business-loan delinquencies',
  homePx: 'Case-Shiller home prices', mort30: '30-yr mortgage rate', mortDq: 'Mortgage delinquencies', creDq: 'Commercial real estate delinquencies',
  cardDq: 'Credit-card delinquencies', consDq: 'Consumer-loan delinquencies', emOas: 'Emerging-market corporate spread', usd: 'US dollar index',
  sofr: 'SOFR', real10: '10Y real yield (TIPS)', be10: '10Y breakeven inflation', unrate: 'Unemployment rate', claims: 'Initial jobless claims',
  cpi: 'CPI', sahm: 'Sahm recession indicator', hyg: 'HYG (junk-bond ETF)', bkln: 'BKLN (loan ETF)', hygVol: 'HYG volume',
  price: 'PDI market price', nav: 'PDI NAV', pdiDiv: 'PDI distributions', pdiVol: 'PDI volume', move: 'MOVE (Treasury volatility)',
  mbb: 'MBB (agency mortgage ETF)', banks: 'KBW bank index', b_JNK: 'JNK (junk-bond ETF)',
};

function prep(rows, lag = 0) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const out = rows.filter((r) => Number.isFinite(r?.[1])).map(([d, v]) => ({ d, t: T(d) + lag * DAY, v }));
  out.sort((a, b) => a.t - b.t);
  return out.length ? out : null;
}

// Index of the last observation visible at time t (binary search)
export function idxAt(ser, t) {
  if (!ser || !ser.length || ser[0].t > t) return -1;
  let lo = 0, hi = ser.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ser[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function makeStore(data, state = {}, history = null) {
  const raw = data?.series || {};
  const S = {};
  for (const [k, rows] of Object.entries(raw)) S[k] = prep(rows, LAGS[k] || 0);
  const H = {};
  if (history?.series) for (const [k, rows] of Object.entries(history.series)) H[k] = prep(rows, LAGS[k] || 0);
  const ends = Object.entries(S)
    .filter(([k, s]) => s && ['oas', 'price', 'hyg', 'y2', 'vix'].includes(k))
    .map(([, s]) => s[s.length - 1].t);
  const tNow = ends.length ? Math.max(...ends) : Date.now();
  return { S, H, state, sources: data?.sources || {}, news: data?.news || [], tNow, generatedAt: data?.generatedAt, histSources: history?.sources || {} };
}

// A read-only, time-bounded view of the store. `keys` restricts what can be read.
export function view(store, t, keys = null, agentId = '') {
  const allowed = keys ? new Set(keys) : null;
  const check = (k) => {
    if (allowed && !allowed.has(k) && !k.startsWith('b_')) throw new Error(`Agent ${agentId} read undeclared series "${k}"`);
  };
  const ser = (k) => { check(k); return store.S[k]; };
  const used = new Set();
  const v = {
    t,
    date: iso(t),
    state: store.state,
    has: (k) => { check(k); return idxAt(store.S[k], t) >= 0; },
    // Latest value published by t (null if nothing recent enough)
    at(k, maxAgeDays = 12) {
      const s = ser(k); const i = idxAt(s, t);
      used.add(k);
      if (i < 0) return null;
      const age = (t - s[i].t) / DAY;
      const limit = Math.max(maxAgeDays, (FREQ[k] || 0) * 2.2);
      return age > limit ? null : { v: s[i].v, d: s[i].d, t: s[i].t, age };
    },
    // Value roughly `days` before t
    ago(k, days, maxAgeDays = 12) {
      const s = ser(k); const i = idxAt(s, t - days * DAY);
      if (i < 0) return null;
      const age = (t - days * DAY - s[i].t) / DAY;
      return age > Math.max(maxAgeDays, (FREQ[k] || 0) * 2.2) ? null : { v: s[i].v, d: s[i].d, t: s[i].t };
    },
    change(k, days) {
      const a = v.at(k), b = v.ago(k, days);
      return a && b ? a.v - b.v : null;
    },
    pctChange(k, days) {
      const a = v.at(k), b = v.ago(k, days);
      return a && b && b.v ? (a.v / b.v - 1) * 100 : null;
    },
    // Values in the window (t - days, t]
    window(k, days) {
      const s = ser(k); const i = idxAt(s, t);
      if (i < 0) return [];
      const out = [];
      for (let j = i; j >= 0 && s[j].t > t - days * DAY; j--) out.push(s[j].v);
      return out.reverse();
    },
    // Share of the trailing window at or below the current value (0..1)
    pctile(k, days) {
      const w = v.window(k, days); const now = v.at(k);
      if (!now || w.length < 30) return null;
      return w.filter((x) => x <= now.v).length / w.length;
    },
    mean(k, days) { const w = v.window(k, days); return w.length ? w.reduce((a, b) => a + b, 0) / w.length : null; },
    max(k, days) {
      const s = ser(k); const i = idxAt(s, t);
      let best = null;
      for (let j = i; j >= 0 && s[j].t > t - days * DAY; j--) if (!best || s[j].v > best.v) best = s[j];
      return best;
    },
    min(k, days) {
      const s = ser(k); const i = idxAt(s, t);
      let best = null;
      for (let j = i; j >= 0 && s[j].t > t - days * DAY; j--) if (!best || s[j].v < best.v) best = s[j];
      return best;
    },
    // Rows (for technical indicators), last n observations at or before t
    rows(k, n) {
      const s = ser(k); const i = idxAt(s, t);
      return i < 0 ? [] : s.slice(Math.max(0, i - n + 1), i + 1);
    },
    sourceOf(k) { return store.sources[k]?.source || LABELS[k] || k; },
    used,
    // Long-history series (history.json), same point-in-time rules
    hRows(k) {
      if (allowed && !allowed.has('H:' + k)) throw new Error(`Agent ${agentId} read undeclared history series "${k}"`);
      const s = store.H[k]; const i = idxAt(s, t);
      return i < 0 ? [] : s.slice(0, i + 1);
    },
  };
  return v;
}

// Freshness of every series an agent declared, as of time t
export function freshness(store, keys, t) {
  const out = [];
  for (const k of keys) {
    const s = store.S[k]; const i = idxAt(s, t);
    if (i < 0) { out.push({ key: k, label: LABELS[k] || k, status: 'missing' }); continue; }
    const age = Math.round((t - s[i].t) / DAY);
    const limit = Math.max(5, (FREQ[k] || 1) * 2.2);
    const src = store.sources[k];
    out.push({
      key: k, label: LABELS[k] || k, last: s[i].d, age, source: src?.source || 'FRED / Yahoo',
      status: src?.stale ? 'stale' : age > limit ? 'stale' : 'fresh',
      lagged: !!LAGS[k],
    });
  }
  return out;
}
