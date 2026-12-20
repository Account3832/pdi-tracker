// ---------------------------------------------------------------------------
// Quant model: systematic factors + rules-based position sizing for PDI.
//
// Educational model, not advice. It mirrors how systematic credit managers
// typically combine factors (trend, value, carry/discount, relative strength)
// and size with volatility targeting. Every signal on day i uses only data
// available on or before day i; trades apply from the next day.
// ---------------------------------------------------------------------------
import { longRunOasPct } from './engine.js';
const DAY = 864e5;
const T = (d) => new Date(d + 'T00:00:00Z').getTime();
const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));

export const QUANT_DEFAULTS = {
  targetVol: 15, // % a year: the risk level the model aims for
  steps: 4, // exposure moves in quarters: 0, 25, 50, 75, 100%
  buffer: 12, // % points the raw signal must move past a step before the model changes
  ddGuard: 20, // % drop from the 1-year high that, with a negative trend, caps exposure at 25%
  weights: { trend: 0.3, credit: 0.2, value: 0.15, discount: 0.2, relative: 0.15 },
};

// The two playbooks. 'value' follows the publicly described philosophy of credit value and
// distressed investors (buy fear and discounts with a margin of safety, stage in, get defensive
// when markets are complacent). 'trend' follows systematic managers (ride trends, cut risk in
// sell-offs). Neither claims to replicate any firm's actual positions.
export const STYLES = {
  value: {
    name: 'Credit value style',
    inspired: 'Inspired by the published philosophies of credit value and distressed investors such as Oaktree, Baupost and Elliott',
    weights: { value: 0.3, discount: 0.3, fear: 0.2, relative: 0.2 },
    rules: [
      'Adds when spreads are wide, fear is high and PDI trades well below NAV: buying from forced sellers with a margin of safety.',
      'Falling-knife rule: while spreads are still making new highs, size is capped at 50% so you can add more later.',
      'Pendulum rule: when spreads are in the tightest 20% of their long-run history or PDI trades at a 5%+ premium, exposure is capped at 25%.',
      'Size for the worst case: volatility targeting keeps a crash from sinking the position.',
    ],
  },
  trend: {
    name: 'Systematic trend style',
    inspired: 'How systematic (quant) credit managers typically trade: follow trends and cut risk when markets fall',
    weights: { trend: 0.3, credit: 0.2, value: 0.15, discount: 0.2, relative: 0.15 },
    rules: [
      'Adds when PDI and credit are trending up; trims when trends turn down.',
      'Drawdown guard: after a 20%+ fall with a negative trend, exposure is capped at 25%.',
      'Volatility targeting: smaller positions when PDI is swinging hard.',
    ],
  },
};

export const FACTORS = {
  trend: { name: 'PDI trend (total return)', plain: 'Is PDI, counting its payouts, up over the last 3, 6 and 12 months? Trend-following is the most widely used systematic signal.' },
  credit: { name: 'Credit trend (HY spreads)', plain: 'Have junk-bond spreads tightened (good) or widened (bad) over the last 3 months?' },
  value: { name: 'Credit value', plain: 'Are junk-bond spreads wide versus their long-run history (since 1997)? Wide spreads have historically meant better returns ahead, so cheaper scores higher. FRED only keeps 3 years of this data, so the long-run part uses a curve fitted to published long-run figures.' },
  discount: { name: 'Discount vs its own history', plain: 'Is PDI’s discount unusually deep versus the past year? Unusual discounts tend to narrow: the classic closed-end-fund signal.' },
  relative: { name: 'PDI vs the junk-bond market', plain: 'Is PDI beating or lagging HYG over 3 months? Lagging can flag fund-specific problems.' },
  fear: { name: 'Fear and forced selling', plain: 'How fearful is the market? A high VIX and the riskiest bonds (CCC) trading far below safer ones (BB), versus the last few years, signal forced sellers, which value investors treat as opportunity.' },
};

function align(series, dates) {
  // value on or before each date (forward fill)
  const out = new Array(dates.length).fill(null);
  if (!series || !series.length) return out;
  let j = 0;
  for (let i = 0; i < dates.length; i++) {
    const t = dates[i];
    while (j + 1 < series.length && T(series[j + 1][0]) <= t) j++;
    if (T(series[j][0]) <= t && t - T(series[j][0]) < 10 * DAY) out[i] = series[j][1];
  }
  return out;
}

function stats(vals) {
  const v = vals.filter((x) => x != null);
  if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
  return { m, sd };
}

export function quantModel(data, opts) {
  const style = opts?.style === 'trend' ? 'trend' : 'value';
  const o = { ...QUANT_DEFAULTS, ...(opts || {}), style, weights: { ...STYLES[style].weights } };
  const S = data?.series || {};
  if (!S.price || S.price.length < 300) return null;

  const dates = S.price.map((r) => T(r[0]));
  const ds = S.price.map((r) => r[0]);
  const px = S.price.map((r) => r[1]);
  const nav = align(S.nav, dates);
  const oas = align(S.oas, dates);
  const hyg = align(S.hyg, dates);
  const sofr = align(S.sofr || S.ff, dates);
  const vix = align(S.vix, dates);
  const qgap = align(S.ccc && S.bb ? S.ccc.map(([d, v], k) => [d, v - (S.bb.find((b) => b[0] === d)?.[1] ?? NaN)]).filter((r) => Number.isFinite(r[1])) : null, dates);
  const divMap = new Map((S.pdiDiv || []).map(([d, a]) => [d, a]));
  const hasDivs = divMap.size > 0;

  // Total-return index (payouts reinvested on the ex-date)
  const tr = [1];
  for (let i = 1; i < px.length; i++) tr.push(tr[i - 1] * ((px[i] + (divMap.get(ds[i]) || 0)) / px[i - 1]));
  const prem = px.map((p, i) => (nav[i] ? (p / nav[i] - 1) * 100 : null));

  const n = px.length;
  const raw = new Array(n).fill(null), factorsAt = new Array(n).fill(null), volAt = new Array(n).fill(null);
  const ret = (arr, i, k) => (i - k >= 0 && arr[i - k] ? arr[i] / arr[i - k] - 1 : null);

  for (let i = 252; i < n; i++) {
    const f = {};
    // 1) Trend: average sign-ish of 3/6/12-month total return, plus price vs 200-day average
    const rs = [ret(tr, i, 63), ret(tr, i, 126), ret(tr, i, 252)].filter((x) => x != null);
    const ma200 = px.slice(i - 199, i + 1).reduce((a, b) => a + b, 0) / 200;
    f.trend = clamp((rs.reduce((a, r) => a + Math.tanh(r / 0.05), 0) / rs.length) * 0.75 + (px[i] > ma200 ? 0.25 : -0.25));
    // 2) Credit trend: 3-month change in HY OAS (tightening is good)
    if (oas[i] != null && oas[i - 63] != null) f.credit = clamp(-Math.tanh((oas[i] - oas[i - 63]) / 0.5));
    // 3) Value: percentile of OAS within the available history up to today (max 5y)
    const hist = oas.slice(Math.max(0, i - 1260), i + 1).filter((x) => x != null);
    // Mostly the long-run (since-1997) percentile; a little of the recent 3-year one
    if (oas[i] != null) {
      const lr = longRunOasPct(oas[i]);
      const recent = hist.length > 250 ? hist.filter((x) => x <= oas[i]).length / hist.length : lr;
      f.value = clamp((0.75 * lr + 0.25 * recent - 0.5) * 2);
    }
    // 4) Discount z-score vs trailing 1 year (deeper than usual = positive)
    const st = stats(prem.slice(i - 251, i + 1));
    if (st && st.sd > 0 && prem[i] != null) f.discount = clamp(-((prem[i] - st.m) / st.sd) / 2);
    // 5) Relative strength: PDI total return vs HYG over 3 months
    if (hyg[i] != null && hyg[i - 63] != null) {
      const rel = ret(tr, i, 63) - (hyg[i] / hyg[i - 63] - 1 + 0.0135); // HYG price + ~1.35% payout per quarter
      f.relative = clamp(Math.tanh(rel / 0.05));
    }
    // 6) Fear / forced selling (contrarian): VIX and CCC-BB gap percentiles vs history
    const pctOf = (arr, v) => { const h = arr.slice(Math.max(0, i - 1260), i + 1).filter((z) => z != null); return h.length > 250 && v != null ? h.filter((z) => z <= v).length / h.length : null; };
    const fp = [pctOf(vix, vix[i]), pctOf(qgap, qgap[i])].filter((z) => z != null);
    if (fp.length) f.fear = clamp((fp.reduce((a, b) => a + b, 0) / fp.length - 0.5) * 2);
    let w = 0, x = 0;
    for (const [k, v] of Object.entries(f)) { w += o.weights[k] || 0; x += (o.weights[k] || 0) * v; }
    const composite = w ? x / w : 0;
    // realised volatility of daily total return over 60 days
    const r60 = [];
    for (let k = i - 59; k <= i; k++) r60.push(Math.log(tr[k] / tr[k - 1]));
    const vs = stats(r60);
    volAt[i] = vs ? vs.sd * Math.sqrt(252) * 100 : null;
    factorsAt[i] = { ...f, composite };
    // Exposure before rounding
    const signalExp = clamp(0.5 + 0.5 * composite, 0, 1);
    const volScale = volAt[i] ? Math.min(1, o.targetVol / volAt[i]) : 1;
    let e = signalExp * volScale;
    const hi = Math.max(...px.slice(i - 251, i + 1));
    const dd = (px[i] / hi - 1) * 100;
    let guarded = false, rule = null;
    if (style === 'trend') {
      guarded = dd <= -o.ddGuard && f.trend < 0;
      if (guarded) { e = Math.min(e, 0.25); rule = 'Drawdown guard: capped at 25%'; }
    } else {
      // Falling knife: spreads at/near a fresh 3-month high within the last 2 weeks
      const win = oas.slice(i - 63, i + 1).filter((z) => z != null);
      const recent = oas.slice(i - 10, i + 1).filter((z) => z != null);
      if (win.length && recent.length && Math.max(...recent) >= Math.max(...win) - 0.02 && e > 0.5) { e = 0.5; guarded = true; rule = 'Falling-knife rule: capped at 50%'; }
      // Pendulum at greed: tight spreads or a rich premium
      const vpct = oas[i] != null ? longRunOasPct(oas[i]) : null;
      if ((vpct != null && vpct < 0.2) || (prem[i] != null && prem[i] > 5)) { if (e > 0.25) { e = 0.25; guarded = true; rule = 'Pendulum rule: capped at 25% (markets complacent or PDI expensive)'; } }
    }
    raw[i] = { e: e * 100, signalExp: signalExp * 100, volScale, dd, guarded, rule };
  }

  // Stepped exposure with a buffer so it doesn't flip on small moves
  const step = 100 / o.steps;
  const exp = new Array(n).fill(null);
  let cur = null;
  for (let i = 0; i < n; i++) {
    if (!raw[i]) continue;
    const target = Math.round(raw[i].e / step) * step;
    if (cur == null) cur = target;
    else if (target !== cur && Math.abs(raw[i].e - cur) >= step / 2 + o.buffer / 2) cur = target;
    exp[i] = cur;
  }

  // Backtest: trade on the next day's return; idle cash earns SOFR
  const start = exp.findIndex((x) => x != null);
  const bt = [], bh = [];
  let m = 1, b = 1, trades = 0, invested = 0;
  for (let i = start; i < n; i++) {
    if (i > start) {
      const r = tr[i] / tr[i - 1] - 1;
      const cash = ((sofr[i - 1] ?? 4) / 100) / 252;
      const e = exp[i - 1] / 100;
      m *= 1 + e * r + (1 - e) * cash;
      b *= 1 + r;
      if (exp[i] !== exp[i - 1]) trades++;
    }
    invested += exp[i];
    bt.push([ds[i], m]);
    bh.push([ds[i], b]);
  }
  const perf = (arr) => {
    const vals = arr.map((r) => r[1]);
    const years = (T(arr[arr.length - 1][0]) - T(arr[0][0])) / (365.25 * DAY);
    let peak = vals[0], mdd = 0;
    for (const v of vals) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
    const daily = vals.slice(1).map((v, k) => Math.log(v / vals[k]));
    const st = stats(daily);
    const cagr = Math.pow(vals[vals.length - 1] / vals[0], 1 / years) - 1;
    const vol = st ? st.sd * Math.sqrt(252) : 0;
    return { total: (vals[vals.length - 1] / vals[0] - 1) * 100, cagr: cagr * 100, mdd: mdd * 100, vol: vol * 100, ratio: vol ? cagr / vol : 0 };
  };

  const last = n - 1;
  const weekAgo = Math.max(start, last - 5), monthAgo = Math.max(start, last - 21);
  const lastChange = (() => { for (let i = last; i > start; i--) if (exp[i] !== exp[i - 1]) return { date: ds[i], from: exp[i - 1], to: exp[i] }; return null; })();
  return {
    asOf: ds[last],
    exposure: exp[last],
    rawExposure: raw[last].e,
    sizing: raw[last],
    vol: volAt[last],
    factors: factorsAt[last],
    prevWeek: exp[weekAgo],
    prevMonth: exp[monthAgo],
    lastChange,
    history: ds.slice(start).map((d, k) => ({ d, t: dates[start + k], e: exp[start + k], raw: raw[start + k].e })),
    backtest: { model: bt, hold: bh, statsModel: perf(bt), statsHold: perf(bh), trades, avgInvested: invested / (n - start), from: ds[start], to: ds[last], hasDivs },
    opts: o,
    style,
  };
}
