// ---------------------------------------------------------------------------
// Turnaround score
//
// Scores each signal credit specialists watch as improving (+1), neutral (0)
// or worsening (−1) on every trading day, using only data available on that
// day. Signals are grouped the way practitioners think about them:
//   leading     – tends to turn first (spreads, quality spreads, lending, Fed, fear)
//   coincident  – moves with the turn (stress indexes, HY ETF demand, PDI's NAV/discount)
//   lagging     – confirms after the fact (delinquencies, distress)
// Score = weighted average mapped to 0–100 (50 = balanced).
// ---------------------------------------------------------------------------
import { longRunOasPct } from './engine.js';
const DAY = 864e5;
const T = (d) => new Date(d + 'T00:00:00Z').getTime();

// index of last observation on or before t (binary search); -1 if none
function idxAt(ser, t) {
  if (!ser || !ser.length) return -1;
  let lo = 0, hi = ser.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (ser[m]._t <= t) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}
// lagDays: how long after its date an observation is actually published,
// so the daily history only uses data that was known on each day
function prep(ser, lagDays = 0) {
  if (!ser || !ser.length) return null;
  return ser.map(([d, v]) => ({ d, v, _t: T(d) + lagDays * DAY }));
}
const LAGS = { sloos: 40, delinq: 135, mortDq: 135, creDq: 135, cardDq: 135, consDq: 135, homePx: 90, stlfsi: 3, nfci: 5 };
function at(ser, t, maxAgeDays = 10) {
  if (!ser) return null;
  const i = idxAt(ser, t);
  if (i < 0) return null;
  if (t - ser[i]._t > maxAgeDays * DAY) return null;
  return ser[i];
}
function ago(ser, t, days, maxAgeDays = 10) {
  return at(ser, t - days * DAY, maxAgeDays);
}
function maxIn(ser, t, days) {
  if (!ser) return null;
  const i1 = idxAt(ser, t);
  let best = null;
  for (let i = i1; i >= 0 && ser[i]._t >= t - days * DAY; i--) if (!best || ser[i].v > best.v) best = ser[i];
  return best;
}
function meanIn(ser, t, days) {
  const i1 = idxAt(ser, t);
  let sum = 0, n = 0;
  for (let i = i1; i >= 0 && ser[i]._t > t - days * DAY; i--) { sum += ser[i].v; n++; }
  return n ? sum / n : null;
}
const bp = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x * 100))} bp`;
const sgn = (x, dp = 2) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(dp)}`;

// ---------------------------------------------------------------------------
// Signal definitions. Each eval(t, S) returns { state, reading, detail } or null.
// ---------------------------------------------------------------------------
export const SIGNALS = [
  {
    key: 'oasMomentum', slice: 'corp', group: 'leading', weight: 2,
    name: 'Junk-bond spreads: direction',
    plain: 'Is the extra yield on junk bonds falling (lenders calmer) or rising (more fear)? Spreads usually turn before defaults do.',
    eval(t, S) {
      const now = at(S.oas, t), was = ago(S.oas, t, 28);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      return {
        state: ch < -0.15 ? 1 : ch > 0.15 ? -1 : 0,
        reading: `${now.v.toFixed(2)}% (${bp(ch)} in 4 wks)`,
        detail: ch < -0.15 ? 'Spreads have narrowed over the past month.' : ch > 0.15 ? 'Spreads are still widening.' : 'Spreads are roughly flat over the past month.',
      };
    },
  },
  {
    key: 'oasPeak', slice: 'corp', group: 'leading', weight: 2,
    name: 'Junk-bond spreads: peak passed?',
    plain: 'Has the spread already hit a high and backed off for a few weeks? A peak followed by lower highs is the classic early-turn pattern.',
    eval(t, S) {
      const now = at(S.oas, t), pk = maxIn(S.oas, t, 91);
      if (!now || !pk) return null;
      const off = pk.v - now.v, weeks = (t - pk._t) / (7 * DAY);
      let state = 0, detail;
      if (off < 0.05) { state = -1; detail = 'Spreads are at or near their 3-month high.'; }
      else if (off >= 0.3 && weeks >= 3) { state = 1; detail = `${Math.round(off * 100)} bp below the 3-month peak, set ${Math.round(weeks)} weeks ago.`; }
      else detail = `${Math.round(off * 100)} bp below the 3-month peak (${Math.round(weeks)} wks ago). Needs 30+ bp and 3+ weeks to count.`;
      return { state, reading: `peak ${pk.v.toFixed(2)}%`, detail };
    },
  },
  {
    key: 'quality', slice: 'corp', group: 'leading', weight: 2,
    name: 'Riskiest vs. safer junk (CCC vs. BB)',
    plain: 'When the weakest bonds (CCC) stop falling faster than the stronger ones (BB), panic is easing.',
    eval(t, S) {
      const c = at(S.ccc, t), b = at(S.bb, t), c0 = ago(S.ccc, t, 28), b0 = ago(S.bb, t, 28);
      if (!c || !b || !c0 || !b0) return null;
      const gap = c.v - b.v, ch = gap - (c0.v - b0.v);
      return {
        state: ch < -0.25 ? 1 : ch > 0.25 ? -1 : 0,
        reading: `gap ${gap.toFixed(2)}% (${bp(ch)} in 4 wks)`,
        detail: ch < -0.25 ? 'The riskiest bonds are recovering faster than safer ones.' : ch > 0.25 ? 'The riskiest bonds are still being dumped faster.' : 'Risky and safer junk bonds are moving together.',
      };
    },
  },
  {
    key: 'lending', group: 'leading', weight: 1.5,
    name: 'Bank lending standards',
    plain: "From the Fed's quarterly survey of loan officers. When fewer banks are tightening, credit usually improves within a few quarters.",
    eval(t, S) {
      const now = at(S.sloos, t, 120);
      if (!now) return null;
      const prev = ago(S.sloos, now._t, 80, 120);
      const ch = prev ? now.v - prev.v : 0;
      let state = 0, detail;
      if (now.v < 0) { state = 1; detail = 'More banks are easing than tightening.'; }
      else if (prev && ch <= -5) { state = 1; detail = 'Still tightening, but fewer banks than last quarter: tightening looks past its peak.'; }
      else if (prev && ch >= 5 && now.v > 0) { state = -1; detail = 'More banks are tightening than last quarter.'; }
      else detail = now.v > 0 ? 'Banks are tightening at about the same pace as last quarter.' : 'Standards are about unchanged.';
      return { state, reading: `net ${now.v.toFixed(1)}% tightening${prev ? ` (${sgn(ch, 1)} vs prior qtr)` : ''}`, detail };
    },
  },
  {
    key: 'fed', group: 'leading', weight: 1,
    name: 'Fed: cutting without panic?',
    plain: 'Markets pricing Fed cuts helps, but only if it is not a panic. A rate drop during a crash is a warning, not relief.',
    eval(t, S) {
      const y2 = at(S.y2, t), ff = at(S.ff, t), vix = at(S.vix, t);
      if (!y2 || !ff) return null;
      const gap = y2.v - ff.v, panic = vix && vix.v >= 30;
      let state = 0, detail;
      if (gap < -0.25 && !panic) { state = 1; detail = 'The 2Y sits below the Fed rate: markets expect cuts, and volatility is contained.'; }
      else if (gap < -0.25 && panic) { state = -1; detail = 'Cuts are priced, but alongside panic: a flight to safety.'; }
      else if (gap > 0.25) { state = -1; detail = 'The 2Y sits above the Fed rate: markets expect tighter policy.'; }
      else detail = 'Markets expect the Fed to stay roughly on hold.';
      return { state, reading: `2Y ${bp(gap)} vs fed funds`, detail };
    },
  },
  {
    key: 'fear', group: 'leading', weight: 1,
    name: 'Fear and positioning (VIX curve)',
    plain: 'When short-term fear (VIX) spikes above 3-month fear, investors are panic-selling. A spike that has just faded often marks capitulation.',
    eval(t, S) {
      const v = at(S.vix, t), v3 = at(S.vix3m, t);
      if (!v || !v3) return null;
      const r = v.v / v3.v;
      let recentPanic = false;
      for (let k = 1; k <= 30; k++) {
        const a = at(S.vix, t - k * DAY, 4), b = at(S.vix3m, t - k * DAY, 4);
        if (a && b && a.v / b.v > 1) { recentPanic = true; break; }
      }
      let state = 0, detail;
      if (r > 1) { state = -1; detail = 'Short-term fear is above longer-term fear: active panic.'; }
      else if (recentPanic && r < 0.95) { state = 1; detail = 'A panic in the last month has faded: often a sign selling is exhausted.'; }
      else detail = r < 0.9 ? 'Calm: no sign of forced selling.' : 'Fear is elevated but not in panic.';
      return { state, reading: `VIX/VIX3M ${r.toFixed(2)}`, detail };
    },
  },
  {
    key: 'stress', group: 'coincident', weight: 1.5,
    name: 'St. Louis Fed Financial Stress Index',
    plain: 'Combines 18 market measures into one number. Zero is normal; above zero is stress.',
    eval(t, S) {
      const now = at(S.stlfsi, t, 14), was = ago(S.stlfsi, t, 28, 14);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      let state = 0;
      if (ch < -0.1 || (Math.abs(ch) <= 0.1 && now.v < -0.5)) state = 1;
      else if (ch > 0.1 || (Math.abs(ch) <= 0.1 && now.v > 1)) state = -1;
      return { state, reading: `${now.v.toFixed(2)} (${sgn(ch)} in 4 wks)`, detail: state > 0 ? 'Market stress is easing or low.' : state < 0 ? 'Market stress is rising or high.' : 'Market stress is steady.' };
    },
  },
  {
    key: 'conditions', group: 'coincident', weight: 1,
    name: 'Chicago Fed Financial Conditions',
    plain: 'Measures how easy it is to borrow across the economy. Negative is looser than average; positive is tighter.',
    eval(t, S) {
      const now = at(S.nfci, t, 14), was = ago(S.nfci, t, 28, 14);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      const state = ch < -0.05 ? 1 : ch > 0.05 ? -1 : 0;
      return { state, reading: `${now.v.toFixed(2)} (${sgn(ch)} in 4 wks)`, detail: state > 0 ? 'Borrowing conditions are loosening.' : state < 0 ? 'Borrowing conditions are tightening.' : 'Borrowing conditions are steady.' };
    },
  },
  {
    key: 'demand', slice: 'corp', group: 'coincident', weight: 1,
    name: 'Demand for junk bonds (HYG fund)',
    plain: "Stand-in for fund flows and new issuance, which aren't free. When the biggest junk-bond ETF trades above its 50-day average and rising, buyers are back.",
    eval(t, S) {
      const now = at(S.hyg, t), ma = meanIn(S.hyg, t, 72), maPrev = meanIn(S.hyg, t - 14 * DAY, 72);
      if (!now || !ma || !maPrev) return null;
      const above = now.v > ma, rising = ma > maPrev;
      const state = above && rising ? 1 : !above && !rising ? -1 : 0;
      return { state, reading: `$${now.v.toFixed(2)} vs 50-day $${ma.toFixed(2)}`, detail: state > 0 ? 'Above a rising 50-day average: buyers are returning.' : state < 0 ? 'Below a falling 50-day average: money is still leaving.' : 'Mixed: no clear trend in demand.' };
    },
  },
  {
    key: 'pdiNav', group: 'coincident', weight: 1,
    name: "PDI's NAV",
    plain: "Is the value of PDI's own holdings recovering?",
    eval(t, S) {
      const now = at(S.nav, t), was = ago(S.nav, t, 28);
      if (!now || !was) return null;
      const ch = (now.v / was.v - 1) * 100;
      return { state: ch > 1 ? 1 : ch < -1 ? -1 : 0, reading: `$${now.v.toFixed(2)} (${sgn(ch, 1)}% in 4 wks)`, detail: ch > 1 ? 'NAV is rising.' : ch < -1 ? 'NAV is still falling.' : 'NAV is flat.' };
    },
  },
  {
    key: 'pdiDiscount', group: 'coincident', weight: 1,
    name: "PDI's discount",
    plain: 'Are buyers stepping in? A discount that is shrinking means demand for the shares is returning.',
    eval(t, S) {
      const p = at(S.price, t), n = at(S.nav, t), p0 = ago(S.price, t, 28), n0 = ago(S.nav, t, 28);
      if (!p || !n || !p0 || !n0) return null;
      const prem = (p.v / n.v - 1) * 100, ch = prem - (p0.v / n0.v - 1) * 100;
      return { state: ch > 1 ? 1 : ch < -1 ? -1 : 0, reading: `${prem.toFixed(1)}% (${sgn(ch, 1)} pts in 4 wks)`, detail: ch > 1 ? 'The discount is narrowing.' : ch < -1 ? 'The discount is widening.' : 'The discount is steady.' };
    },
  },
  {
    key: 'distress', slice: 'corp', group: 'lagging', weight: 0.75,
    name: 'Distress (CCC spreads, 3 months)',
    plain: "Stand-in for the distress ratio: the share of junk bonds trading 1,000+ bp over Treasuries (the standard definition; the data isn’t free). Confirms a turn after it starts.",
    eval(t, S) {
      const now = at(S.ccc, t), was = ago(S.ccc, t, 91);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      return { state: ch < -0.5 ? 1 : ch > 0.5 ? -1 : 0, reading: `${now.v.toFixed(2)}% (${bp(ch)} in 3 mo)`, detail: ch < -0.5 ? 'Distress is easing.' : ch > 0.5 ? 'Distress is building.' : 'Distress is steady.' };
    },
  },
  {
    key: 'defaults', slice: 'loans', group: 'lagging', weight: 0.75,
    name: 'Business loan delinquencies',
    plain: 'Stand-in for default rates (rating-agency default data isn’t free). Defaults peak after spreads do, so this confirms rather than predicts. A slowdown in the rise counts as neutral, not negative.',
    eval(t, S) {
      const now = at(S.delinq, t, 200);
      if (!now) return null;
      const prev = ago(S.delinq, now._t, 80, 120);
      if (!prev) return null;
      const prev2 = ago(S.delinq, prev._t, 80, 120);
      const ch = now.v - prev.v, chPrev = prev2 ? prev.v - prev2.v : null;
      const slowing = ch > 0.03 && chPrev != null && ch < chPrev - 0.02;
      let state = 0, detail;
      if (ch < -0.03) { state = 1; detail = 'Delinquencies have peaked and are falling.'; }
      else if (slowing) { detail = 'Still rising, but more slowly than last quarter. Credit investors watch for this deceleration as the first sign of a peak.'; }
      else if (ch > 0.03) { state = -1; detail = chPrev != null && ch > chPrev + 0.02 ? 'Delinquencies are rising faster.' : 'Delinquencies are still rising.'; }
      else detail = 'Delinquencies are flat.';
      return { state, reading: `${now.v.toFixed(2)}% (${sgn(ch)} vs prior qtr${chPrev != null ? `; prior ${sgn(chPrev)}` : ''})`, detail };
    },
  },
];

// ---------- technical helpers (computed once per series, past data only) ----------
function ema(vals, n) {
  const k = 2 / (n + 1), out = [];
  vals.forEach((v, i) => out.push(i ? v * k + out[i - 1] * (1 - k) : v));
  return out;
}
export function techOf(ser) {
  if (!ser || ser.length < 60) return null;
  const c = ser.map((p) => p.v);
  const macd = ema(c, 12).map((v, i) => v - ema(c, 26)[i]);
  const sig = ema(macd, 9);
  const hist = macd.map((v, i) => v - sig[i]);
  const rsi = new Array(c.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= 14) { g += up / 14; l += dn / 14; if (i === 14) rsi[i] = 100 - 100 / (1 + g / (l || 1e-9)); }
    else { g = (g * 13 + up) / 14; l = (l * 13 + dn) / 14; rsi[i] = 100 - 100 / (1 + g / (l || 1e-9)); }
  }
  return { c, hist, rsi };
}
function momentumState(ser, tech, t) {
  const i = idxAt(ser, t);
  if (i < 60 || !tech) return null;
  const c = tech.c, rsi = tech.rsi, hist = tech.hist;
  const ma20 = c.slice(i - 19, i + 1).reduce((a, b) => a + b, 0) / 20;
  // bullish divergence: lower price low in the last 10 days vs days 11-40, with a higher RSI low
  let j2 = i, j1 = i - 11;
  for (let k = i - 9; k <= i; k++) if (c[k] < c[j2]) j2 = k;
  for (let k = i - 40; k <= i - 11; k++) if (c[k] < c[j1]) j1 = k;
  const div = c[j2] < c[j1] && rsi[j2] != null && rsi[j1] != null && rsi[j2] > rsi[j1] + 2;
  const histUp = hist[i] > hist[i - 3];
  const above = c[i] > ma20;
  let state = 0;
  if ((div || histUp) && above) state = 1;
  else if (!above && !histUp && rsi[i] < 45) state = -1;
  return { state, div, above, histUp, rsi: rsi[i] };
}

// Latest quarterly reading vs the one before it
function qoq(ser, t) {
  const now = at(ser, t, 200);
  if (!now) return null;
  const prev = ago(ser, now._t, 80, 120);
  return prev ? { now, prev, ch: now.v - prev.v } : null;
}

// Signals for the rest of PDI's portfolio (mortgages, real estate, consumer, EM, loans)
SIGNALS.push(
  {
    key: 'homePrices', group: 'beyond', weight: 1, slice: 'mbs',
    name: 'Home prices (Case-Shiller)',
    plain: "PDI's biggest holding is home-loan bonds without a government guarantee. Rising home prices protect those loans.",
    eval(t, S) {
      const now = at(S.homePx, t, 75);
      if (!now) return null;
      const y = ago(S.homePx, now._t, 365, 40), p = ago(S.homePx, now._t, 91, 40), py = p && ago(S.homePx, p._t, 365, 40);
      if (!y || !p || !py) return null;
      const yoy = (now.v / y.v - 1) * 100, yoyPrev = (p.v / py.v - 1) * 100;
      let state = 0;
      if (yoy > 0 && yoy >= yoyPrev - 0.1) state = 1;
      else if (yoy < 0 || yoy < yoyPrev - 1) state = -1;
      return { state, reading: `${sgn(yoy, 1)}% vs a year ago (3 mo ago: ${sgn(yoyPrev, 1)}%)`, detail: state > 0 ? 'Home prices are rising, which cushions mortgage credit.' : state < 0 ? 'Home price growth is falling fast or prices are dropping.' : 'Home price growth is slowing gently.' };
    },
  },
  {
    key: 'mortRates', group: 'beyond', weight: 0.75, slice: 'mbs',
    name: '30-year mortgage rate',
    plain: 'Lower mortgage rates help borrowers refinance and support housing, which helps mortgage bonds.',
    eval(t, S) {
      const now = at(S.mort30, t, 14), was = ago(S.mort30, t, 56, 14);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      return { state: ch < -0.15 ? 1 : ch > 0.15 ? -1 : 0, reading: `${now.v.toFixed(2)}% (${bp(ch)} in 8 wks)`, detail: ch < -0.15 ? 'Mortgage rates are falling.' : ch > 0.15 ? 'Mortgage rates are rising.' : 'Mortgage rates are steady.' };
    },
  },
  {
    key: 'mortDelinq', group: 'beyond', weight: 1, slice: 'mbs',
    name: 'Home mortgage delinquencies',
    plain: 'Share of home loans behind on payments. Rising late payments hurt mortgage bonds directly.',
    eval(t, S) {
      const q = qoq(S.mortDq, t);
      if (!q) return null;
      return { state: q.ch < -0.03 ? 1 : q.ch > 0.05 ? -1 : 0, reading: `${q.now.v.toFixed(2)}% (${sgn(q.ch)} vs prior qtr)`, detail: q.ch < -0.03 ? 'Fewer homeowners are behind on payments.' : q.ch > 0.05 ? 'More homeowners are falling behind.' : 'Mortgage late payments are steady.' };
    },
  },
  {
    key: 'creDelinq', group: 'beyond', weight: 0.75, slice: 'cre',
    name: 'Commercial real estate delinquencies',
    plain: 'Late payments on office, retail and apartment loans. Commercial real estate was one of PDI’s top contributors last year.',
    eval(t, S) {
      const q = qoq(S.creDq, t);
      if (!q) return null;
      return { state: q.ch < -0.05 ? 1 : q.ch > 0.1 ? -1 : 0, reading: `${q.now.v.toFixed(2)}% (${sgn(q.ch)} vs prior qtr)`, detail: q.ch < -0.05 ? 'Commercial property loans are healing.' : q.ch > 0.1 ? 'Commercial property stress is rising.' : 'Commercial property loans are steady.' };
    },
  },
  {
    key: 'consumer', group: 'beyond', weight: 1, slice: 'abs',
    name: 'Consumer credit (cards and loans)',
    plain: 'PDI’s asset-backed bonds are backed by consumer and auto loans. This tracks how many consumers are behind on payments.',
    eval(t, S) {
      const a = qoq(S.cardDq, t), b = qoq(S.consDq, t);
      if (!a && !b) return null;
      const chs = [a, b].filter(Boolean).map((x) => x.ch);
      const ch = chs.reduce((x, y) => x + y, 0) / chs.length;
      const parts = [a && `cards ${a.now.v.toFixed(2)}%`, b && `all consumer ${b.now.v.toFixed(2)}%`].filter(Boolean).join(', ');
      return { state: ch < -0.05 ? 1 : ch > 0.08 ? -1 : 0, reading: `${parts} (${sgn(ch)} avg vs prior qtr)`, detail: ch < -0.05 ? 'Consumers are catching up on payments.' : ch > 0.08 ? 'More consumers are falling behind.' : 'Consumer late payments are steady.' };
    },
  },
  {
    key: 'em', group: 'beyond', weight: 1, slice: 'sov',
    name: 'Emerging-market spreads',
    plain: 'Extra yield on emerging-market bonds. Falling spreads mean calmer EM markets, which helps PDI’s EM holdings.',
    eval(t, S) {
      const now = at(S.emOas, t), was = ago(S.emOas, t, 28);
      if (!now || !was) return null;
      const ch = now.v - was.v;
      return { state: ch < -0.15 ? 1 : ch > 0.15 ? -1 : 0, reading: `${now.v.toFixed(2)}% (${bp(ch)} in 4 wks)`, detail: ch < -0.15 ? 'EM spreads are narrowing.' : ch > 0.15 ? 'EM spreads are widening.' : 'EM spreads are steady.' };
    },
  },
  {
    key: 'dollar', group: 'beyond', weight: 0.75, slice: 'sov',
    name: 'U.S. dollar',
    plain: 'A strong dollar makes emerging-market debt harder to repay and cuts the value of foreign-currency holdings (like last year’s Turkish lira loss).',
    eval(t, S) {
      const now = at(S.usd, t), was = ago(S.usd, t, 28);
      if (!now || !was) return null;
      const ch = (now.v / was.v - 1) * 100;
      return { state: ch < -1 ? 1 : ch > 1 ? -1 : 0, reading: `${now.v.toFixed(1)} (${sgn(ch, 1)}% in 4 wks)`, detail: ch < -1 ? 'The dollar is weakening: a tailwind for EM debt.' : ch > 1 ? 'The dollar is strengthening: a headwind for EM debt.' : 'The dollar is steady.' };
    },
  },
  {
    key: 'loans', group: 'beyond', weight: 1, slice: 'loans',
    name: 'Leveraged loans (BKLN fund)',
    plain: 'Market signal for PDI’s loan holdings. Above a rising 50-day average means buyers are back in loans.',
    eval(t, S) {
      const now = at(S.bkln, t), ma = meanIn(S.bkln, t, 72), maPrev = meanIn(S.bkln, t - 14 * DAY, 72);
      if (!now || !ma || !maPrev) return null;
      const above = now.v > ma, rising = ma > maPrev;
      const state = above && rising ? 1 : !above && !rising ? -1 : 0;
      return { state, reading: `$${now.v.toFixed(2)} vs 50-day $${ma.toFixed(2)}`, detail: state > 0 ? 'Loan prices are firming.' : state < 0 ? 'Loan prices are still sliding.' : 'Loan prices are mixed.' };
    },
  },
);

// Reversal signals suggested by credit-reversal research, built from free data
SIGNALS.push(
  {
    key: 'exhaustion', group: 'leading', weight: 1.5, slice: 'corp',
    name: 'Spread exhaustion (long-run view)',
    plain: 'The classic distressed-bottom setup: spreads reach stressed levels versus long-run history (80th percentile or higher, roughly 6.6%+), stop widening, then narrow for 2–4 weeks.',
    eval(t, S) {
      const now = at(S.oas, t);
      const pk = maxIn(S.oas, t, 91);
      if (!now || !pk) return null;
      const pNow = longRunOasPct(now.v), pPk = longRunOasPct(pk.v);
      const weeks = (t - pk._t) / (7 * DAY), off = pk.v - now.v;
      let state = 0, detail;
      if (pPk >= 0.8 && weeks >= 2 && weeks <= 8 && off >= 0.3) { state = 1; detail = `Spreads hit stressed levels (${Math.round(pPk * 100)}th percentile) and have narrowed ${Math.round(off * 100)} bp over ${Math.round(weeks)} weeks: the exhaustion pattern.`; }
      else if (pNow >= 0.8 && weeks < 1) { state = -1; detail = 'Spreads are at stressed levels and still making new highs: no exhaustion yet.'; }
      else if (pPk < 0.8) detail = `Spreads are around the ${Math.round(pNow * 100)}th percentile of their long-run range, below average, so this is not a distressed-bottom setup. Cheaper entry points have historically come with much wider spreads.`;
      else detail = 'Spreads are elevated but the exhaustion pattern is not complete.';
      return { state, reading: `${now.v.toFixed(2)}% · ~${Math.round(pNow * 100)}th pct since 1997`, detail };
    },
  },
  {
    key: 'momentum', group: 'reversal', weight: 0.5,
    name: 'Momentum turn (RSI / MACD) in HYG and PDI',
    plain: 'Technical signals: a lower price low with a higher RSI low (bullish divergence), an improving MACD and price back above its 20-day average. Evidence for these is mixed, so they carry little weight.',
    eval(t, S) {
      const a = momentumState(S.hyg, S._tech?.hyg, t), b = momentumState(S.price, S._tech?.price, t);
      if (!a && !b) return null;
      const sum = (a?.state || 0) + (b?.state || 0);
      const state = sum >= 1 ? 1 : sum <= -1 ? -1 : 0;
      const txt = (x, n) => (x ? `${n}: RSI ${x.rsi?.toFixed(0)}, ${x.above ? 'above' : 'below'} 20-day${x.div ? ', bullish divergence' : ''}` : '');
      return { state, reading: [txt(a, 'HYG'), txt(b, 'PDI')].filter(Boolean).join(' · '), detail: state > 0 ? 'Momentum is turning up.' : state < 0 ? 'Momentum is still pointing down.' : 'Momentum is mixed.' };
    },
  },
  {
    key: 'breadth', group: 'reversal', weight: 1,
    name: 'Breadth across credit funds',
    plain: 'How many of 17 credit funds (junk-bond, loan, EM and investment-grade ETFs plus PIMCO closed-end funds) trade above their 50-day average. A healthy recovery is broad, not a few names. Bond-by-bond breadth data isn’t free, so funds stand in.',
    eval(t, S) {
      const keys = Object.keys(S).filter((k) => k.startsWith('b_')).concat(['hyg', 'bkln', 'price']);
      const share = (tt, days) => {
        let n = 0, up = 0;
        for (const k of keys) {
          const ser = S[k]; if (!ser) continue;
          const now = at(ser, tt); const m = meanIn(ser, tt, days);
          if (!now || m == null) continue;
          n++; if (now.v > m) up++;
        }
        return n >= 6 ? { pct: up / n, n } : null;
      };
      const b = share(t, 72), b0 = share(t - 21 * DAY, 72), b200 = share(t, 290);
      if (!b || !b0) return null;
      const rising = b.pct > b0.pct + 0.05, falling = b.pct < b0.pct - 0.05;
      const state = b.pct >= 0.6 && !falling ? 1 : b.pct <= 0.4 && !rising ? -1 : 0;
      return { state, reading: `${Math.round(b.pct * 100)}% above 50-day (${Math.round(b0.pct * 100)}% a month ago)${b200 ? `, ${Math.round(b200.pct * 100)}% above 200-day` : ''}`, detail: state > 0 ? 'Most credit funds are trending up: broad participation.' : state < 0 ? 'Most credit funds are below their averages: weakness is broad.' : rising ? 'Breadth is improving from weak levels.' : 'Breadth is mixed.' };
    },
  },
  {
    key: 'forced', group: 'reversal', weight: 0.75,
    name: 'Forced selling (HYG trading volume)',
    plain: 'Heavy volume while prices fall means forced selling. A volume spike that fades while prices stop falling suggests the selling is exhausted.',
    eval(t, S) {
      const v = S.hygVol, p = S.hyg;
      if (!v || !p) return null;
      const ratio = (tt) => { const a = meanIn(v, tt, 7), b = meanIn(v, tt, 72); return a && b ? a / b : null; };
      const r = ratio(t);
      if (r == null) return null;
      let spike = 0;
      for (let k = 0; k <= 28; k += 2) { const x = ratio(t - k * DAY); if (x != null) spike = Math.max(spike, x); }
      const i = idxAt(p, t); if (i < 20) return null;
      const lo = Math.min(...p.slice(i - 19, i + 1).map((q) => q.v)), now = p[i].v;
      let state = 0, detail;
      if (spike > 1.5 && r < 1.2 && now > lo * 1.01) { state = 1; detail = 'A selling spike has faded and prices have stopped falling: selling looks exhausted.'; }
      else if (r > 1.5 && now <= lo * 1.003) { state = -1; detail = 'Heavy volume with prices at their lows: forced selling is under way.'; }
      else detail = r > 1.3 ? 'Volume is elevated.' : 'No sign of forced selling.';
      return { state, reading: `volume ${r.toFixed(2)}× normal (peak ${spike.toFixed(2)}× in 4 wks)`, detail };
    },
  },
  {
    key: 'equityCredit', group: 'reversal', weight: 0.75,
    name: 'Stocks and credit agree?',
    plain: 'A real recovery shows up in both stocks and bonds. When stocks rise while credit spreads still widen (or the reverse), one market is likely wrong.',
    eval(t, S) {
      const s0 = ago(S.spx, t, 30), s1 = at(S.spx, t), o0 = ago(S.oas, t, 30), o1 = at(S.oas, t);
      if (!s0 || !s1 || !o0 || !o1) return null;
      const sp = (s1.v / s0.v - 1) * 100, oc = o1.v - o0.v;
      let state = 0, detail;
      if (sp > 1 && oc < -0.1) { state = 1; detail = 'Stocks up and spreads narrowing: both markets confirm.'; }
      else if (sp < -1 && oc > 0.1) { state = -1; detail = 'Stocks down and spreads widening: both markets under stress.'; }
      else if (sp > 1 && oc > 0.1) detail = 'Stocks are rising but credit is not: credit often leads, so this is a caution flag.';
      else if (sp < -1 && oc < -0.1) detail = 'Credit is improving while stocks fall: credit may be leading a recovery.';
      else detail = 'No strong move in either market.';
      return { state, reading: `S&P 500 ${sp >= 0 ? '+' : ''}${sp.toFixed(1)}%, HY OAS ${bp(oc)} over 1 month`, detail };
    },
  },
);

export const GROUPS = {
  leading: { name: 'Early signals', blurb: 'Tend to turn first. These carry the most weight.' },
  coincident: { name: 'Market confirmation', blurb: 'Move with a turn as it happens.' },
  lagging: { name: 'Late confirmation', blurb: 'Confirm a turn after it starts.' },
  reversal: { name: 'Reversal confirmation', blurb: 'Technical, breadth, volume and cross-market checks that a turn is real.' },
  beyond: { name: 'Beyond junk bonds', blurb: 'The rest of PDI: home-loan bonds, commercial real estate, consumer loans, emerging markets and loans.' },
};

function scoreAt(t, S) {
  const results = SIGNALS.map((sig) => ({ sig, r: (() => { try { return sig.eval(t, S); } catch { return null; } })() }));
  const agg = (filter) => {
    let w = 0, x = 0;
    for (const { sig, r } of results) if (r && filter(sig)) { w += sig.weight; x += sig.weight * r.state; }
    return w ? x / w : null;
  };
  const all = agg(() => true);
  return {
    results,
    score: all == null ? null : Math.round(50 + 50 * all),
    lead: agg((s) => s.group === 'leading'),
    confirm: agg((s) => s.group !== 'leading'),
  };
}

export function stageOf(lead, confirm) {
  if (lead == null) return { key: 'none', name: 'Not enough data', plain: '' };
  if (lead <= -0.2) return { key: 'down', name: 'Still deteriorating', plain: 'The early signals are still pointing down. Historically, turns have not started from here.' };
  if (lead < 0.2) return { key: 'bottoming', name: 'Possibly bottoming', plain: 'Early signals are mixed: the slide may be slowing, but nothing has turned yet. False starts are common here.' };
  if (confirm == null || confirm < 0.2) return { key: 'early', name: 'Early turn forming', plain: 'Early signals are improving while the confirming ones lag. This is the classic pattern near past bottoms, and also where false starts happen.' };
  return { key: 'recovery', name: 'Recovery confirmed', plain: 'Both early and confirming signals are improving. The turn is visible in the data, so the cheapest prices are usually behind.' };
}

export function zoneOf(score) {
  if (score == null) return { key: 'none', name: '—' };
  if (score < 30) return { key: 'z1', name: 'Worsening' };
  if (score < 45) return { key: 'z2', name: 'Weak, no turn yet' };
  if (score < 55) return { key: 'z3', name: 'Balanced' };
  if (score < 70) return { key: 'z4', name: 'Turn building' };
  return { key: 'z5', name: 'Improving broadly' };
}

export function turnaround(data) {
  const raw = data?.series || {};
  const S = {};
  for (const k of ['oas', 'ccc', 'bb', 'sloos', 'y2', 'ff', 'vix', 'vix3m', 'stlfsi', 'nfci', 'hyg', 'nav', 'price', 'delinq',
    'homePx', 'mort30', 'mortDq', 'creDq', 'cardDq', 'consDq', 'emOas', 'usd', 'bkln', 'spx', 'hygVol']) S[k] = prep(raw[k], LAGS[k] || 0);
  for (const k of Object.keys(raw)) if (k.startsWith('b_')) S[k] = prep(raw[k]);
  S._tech = { hyg: techOf(S.hyg), price: techOf(S.price) };
  const spine = S.oas || S.price;
  if (!spine) return null;

  // Daily history over the last ~9 months (needs ~3 months of look-back for some signals)
  const history = [];
  const startT = spine[spine.length - 1]._t - 280 * DAY;
  for (const p of spine) {
    if (p._t < startT) continue;
    const r = scoreAt(p._t, S);
    if (r.score != null) history.push({ d: p.d, t: p._t, score: r.score, lead: r.lead, confirm: r.confirm });
  }

  const tNow = Math.max(...Object.entries(S).filter(([k, v]) => Array.isArray(v) && v.length).map(([, v]) => v[v.length - 1]._t).filter((x) => x <= Date.now() + DAY));
  const now = scoreAt(tNow, S);
  const signals = now.results.map(({ sig, r }) => ({ ...sig, result: r }));
  const count = (g, st) => signals.filter((x) => x.group === g && x.result && x.result.state === st).length;
  const avail = (g) => signals.filter((x) => x.group === g && x.result).length;
  const weekAgo = history.filter((h) => h.t <= tNow - 7 * DAY).at(-1);
  const monthAgo = history.filter((h) => h.t <= tNow - 30 * DAY).at(-1);

  // How many trading days the score has stayed in its current zone
  const zk = zoneOf(now.score).key;
  let streak = 0;
  for (let i = history.length - 1; i >= 0 && zoneOf(history[i].score).key === zk; i--) streak++;

  // Confirmation rule: 70+ for two straight weeks (10 trading days)
  let above70 = 0;
  for (let i = history.length - 1; i >= 0 && history[i].score >= 70; i--) above70++;

  return {
    above70,
    confirmed: above70 >= 10,
    asOf: new Date(tNow).toISOString().slice(0, 10),
    score: now.score,
    lead: now.lead,
    confirm: now.confirm,
    stage: stageOf(now.lead, now.confirm),
    zone: zoneOf(now.score),
    signals,
    history,
    change7: weekAgo ? now.score - weekAgo.score : null,
    change30: monthAgo ? now.score - monthAgo.score : null,
    streakDays: streak,
    counts: Object.fromEntries(Object.keys(GROUPS).map((g) => [g, { up: count(g, 1), down: count(g, -1), flat: count(g, 0), n: avail(g) }])),
    missing: signals.filter((x) => !x.result).map((x) => x.name),
  };
}
