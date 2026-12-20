// ---------------------------------------------------------------------------
// Core calculations, quick-update parser and regime engine.
// Pure functions only — no React — so they are easy to test and tweak.
// ---------------------------------------------------------------------------

export const DEFAULT_STATE = {
  // PDI fund data (example values — replace with live readings)
  price: 17.6,
  nav: 18.85,
  monthlyDist: 0.2205,
  coverage: 70, // NII / distribution. PIMCO UNII report, Sep 30 2026: 70.39% (3-mo), 70.43% (fiscal YTD); FY2026 NII $1.86 vs $2.65 paid
  leverage: 36.6, // effective leverage, % of total managed assets (CEFConnect, Dec 18 2026)
  sofr: null, // filled from the data feed; PDI's reverse-repo borrowing resets off SOFR
  histMeanPrem: 4.0, // long-run average premium/discount, %
  histStdPrem: 6.0, // long-run std dev of premium/discount, % pts

  // Credit
  oas: 3.35, // ICE BofA US HY OAS, %
  hyYield: 7.15, // ICE BofA US HY Effective Yield, %
  oasWeeks: 2, // how many weeks the current OAS trend has persisted
  oasLowerHighs: false, // OAS making lower highs on bounces?

  // Rates
  y2: 3.55,
  y10: 4.15,
  fed: 'easing', // easing | pause | tightening
  repoSpread: 0.4, // funding spread over short rates, % (assumption)

  // Risk backdrop
  vix: 21,

  // Multi-week trend directions: 'up' | 'flat' | 'down'
  trends: {
    oas: 'flat',
    hyYield: 'flat',
    y2: 'down',
    y10: 'flat',
    discount: 'flat', // 'up' = discount widening (worse), 'down' = narrowing (better)
    nav: 'flat',
    equities: 'flat',
  },

  // Scenario sandbox
  scen: { dOasBps: -50, dTsyBps: -15, targetPrem: -3, spreadDur: 3.5, rateDur: 2.5 },
};

export const TREND_LABELS = {
  oas: { up: 'Widening', flat: 'Flat / Choppy', down: 'Narrowing' },
  hyYield: { up: 'Rising', flat: 'Flat / Choppy', down: 'Falling' },
  y2: { up: 'Rising', flat: 'Flat / Choppy', down: 'Falling' },
  y10: { up: 'Rising', flat: 'Flat / Choppy', down: 'Falling' },
  discount: { up: 'Widening', flat: 'Flat / Choppy', down: 'Narrowing' },
  nav: { up: 'Rising', flat: 'Flat / Choppy', down: 'Falling' },
  equities: { up: 'Rising', flat: 'Choppy', down: 'Falling' },
};

// ---------------------------------------------------------------------------
// Derived metrics
// ---------------------------------------------------------------------------
export function derive(s) {
  const premium = s.nav > 0 ? (s.price / s.nav - 1) * 100 : 0;
  const z = s.histStdPrem > 0 ? (premium - s.histMeanPrem) / s.histStdPrem : 0;
  const annualDist = s.monthlyDist * 12;
  const distYieldPrice = s.price > 0 ? (annualDist / s.price) * 100 : 0;
  const distYieldNav = s.nav > 0 ? (annualDist / s.nav) * 100 : 0;
  const curveBps = (s.y10 - s.y2) * 100;
  const hyTsyComponent = s.hyYield - s.oas;
  const fundingBase = Number.isFinite(s.sofr) ? s.sofr : s.y2;
  const fundingBaseLabel = Number.isFinite(s.sofr) ? 'SOFR' : '2Y';
  const fundingCost = fundingBase + s.repoSpread;
  const carrySpread = s.hyYield - fundingCost; // what borrowed money earns over its cost
  const lev = Math.min(Math.max(s.leverage, 0), 80) / 100;
  const equityMultiplier = 1 / (1 - lev);

  let discountSignal;
  if (premium >= 8) discountSignal = { label: 'Rich premium', tone: 'bad' };
  else if (premium >= 0) discountSignal = { label: 'Premium', tone: 'warn' };
  else if (premium > -6) discountSignal = { label: 'Modest discount', tone: 'neutral' };
  else if (premium > -10) discountSignal = { label: 'Deep discount', tone: 'good' };
  else discountSignal = { label: 'Extreme discount', tone: 'good' };

  let zSignal;
  if (z <= -2) zSignal = { label: 'Very cheap vs its history', tone: 'good' };
  else if (z <= -1) zSignal = { label: 'Cheap vs its history', tone: 'good' };
  else if (z < 1) zSignal = { label: 'Near historical norm', tone: 'neutral' };
  else zSignal = { label: 'Expensive vs its history', tone: 'bad' };

  let curveShape;
  if (curveBps < -10) curveShape = 'Inverted';
  else if (curveBps < 25) curveShape = 'Flat';
  else if (curveBps < 100) curveShape = 'Positively sloped';
  else curveShape = 'Steep';

  return {
    premium, z, annualDist, distYieldPrice, distYieldNav, curveBps, curveShape,
    hyTsyComponent, fundingBase, fundingBaseLabel, fundingCost, carrySpread, lev, equityMultiplier,
    discountSignal, zSignal,
  };
}

// ---------------------------------------------------------------------------
// Scenario: how spread / rate / discount moves would flow to PDI's price
// ---------------------------------------------------------------------------
export function scenario(s, d) {
  const { dOasBps, dTsyBps, targetPrem, spreadDur, rateDur } = s.scen;
  const assetMovePct = -(spreadDur * dOasBps / 100 + rateDur * dTsyBps / 100);
  const navMovePct = assetMovePct * d.equityMultiplier;
  const newNav = s.nav * (1 + navMovePct / 100);
  const newPrice = newNav * (1 + targetPrem / 100);
  const priceReturn = (newPrice / s.price - 1) * 100;
  const totalReturn12m = priceReturn + d.distYieldPrice;
  return { assetMovePct, navMovePct, newNav, newPrice, priceReturn, totalReturn12m };
}

// ---------------------------------------------------------------------------
// Quick-update parser
// e.g. "2Y yield dropped 10 bps, HY OAS jumped 20 bps, PDI price is $13.15, NAV is $14.25"
// ---------------------------------------------------------------------------
const METRICS = [
  { key: 'hyYield', re: /\b(hy|high[\s-]?yield)\s+(effective\s+)?yield\b|\beffective\s+yield\b/i, unit: 'pct' },
  { key: 'oas', re: /\b(hy\s+)?oas\b|\b(hy|high[\s-]?yield|credit)\s+spreads?\b|\bspreads?\b/i, unit: 'pct' },
  { key: 'y10', re: /\b10\s*-?\s*y(ea)?r?s?\b(\s+(treasury|yield|note))*|\btens\b/i, unit: 'pct' },
  { key: 'y2', re: /\b2\s*-?\s*y(ea)?r?s?\b(\s+(treasury|yield|note))*|\btwos\b/i, unit: 'pct' },
  { key: 'nav', re: /\b(pdi\s+)?nav\b|\bnet\s+asset\s+value\b/i, unit: 'usd' },
  { key: 'price', re: /\b(pdi\s+)?(market\s+)?price\b|\bpdi\b/i, unit: 'usd' },
  { key: 'vix', re: /\bvix\b/i, unit: 'pts' },
  { key: 'coverage', re: /\bcoverage\b/i, unit: 'pts' },
  { key: 'leverage', re: /\bleverage\b/i, unit: 'pts' },
];

const DOWN_WORDS = /\b(drop(ped|s)?|fell|fall(s|ing)?|down|decline[sd]?|lower(ed)?|tighten(ed|s|ing)?|narrow(ed|s|ing)?|compress(ed|es|ing)?|eased?|slid|sank|dipped|cut)\b/i;
const UP_WORDS = /\b(jump(ed|s)?|rose|rise[sn]?|rising|up|climb(ed|s)?|widen(ed|s|ing)?|gain(ed|s)?|spik(ed|es)|surg(ed|es)|higher|increase[sd]?|blew\s+out)\b/i;

function trendFromWords(text) {
  if (DOWN_WORDS.test(text)) return 'down';
  if (UP_WORDS.test(text)) return 'up';
  if (/\b(flat|choppy|sideways|unchanged)\b/i.test(text)) return 'flat';
  return null;
}

export function parseQuickUpdate(text, state) {
  const next = structuredClone(state);
  const log = [];
  const clauses = text
    .split(/[,;\n]|\band\b|\.(?=\s|$)/i)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    // Fed stance
    if (/\bfed\b|\bfomc\b/i.test(clause)) {
      let fed = null;
      if (/\b(eas|cut|dovish)/i.test(clause)) fed = 'easing';
      else if (/\b(hik|tighten|hawkish|rais)/i.test(clause)) fed = 'tightening';
      else if (/\b(pause|hold|on hold|wait)/i.test(clause)) fed = 'pause';
      if (fed) {
        next.fed = fed;
        log.push({ ok: true, msg: `Fed expectations → ${fed}` });
        continue;
      }
    }

    // Equities trend
    if (/\b(equities|stocks|s&p|spx|spy|nasdaq)\b/i.test(clause) && !/\bvix\b/i.test(clause)) {
      const t = trendFromWords(clause);
      if (t) {
        next.trends.equities = t;
        log.push({ ok: true, msg: `Equities trend → ${TREND_LABELS.equities[t]}` });
        continue;
      }
    }

    // Lower highs flag
    if (/lower\s+highs/i.test(clause)) {
      next.oasLowerHighs = !/\b(no|not|without)\b/i.test(clause);
      log.push({ ok: true, msg: `OAS lower highs → ${next.oasLowerHighs ? 'yes' : 'no'}` });
    }
    if (/higher\s+highs/i.test(clause) && /\b(oas|spread)/i.test(clause)) {
      next.oasLowerHighs = false;
      log.push({ ok: true, msg: 'OAS making higher highs → lower highs flag off' });
    }

    // Discount trend
    if (/\bdiscount\b/i.test(clause) && !/\$|\d/.test(clause.replace(/\bpdi\b/i, ''))) {
      const t = trendFromWords(clause);
      if (t) {
        next.trends.discount = t;
        log.push({ ok: true, msg: `Discount trend → ${TREND_LABELS.discount[t]}` });
        continue;
      }
    }

    const metric = METRICS.find((m) => m.re.test(clause));
    if (!metric) {
      if (!/lower\s+highs|higher\s+highs/i.test(clause)) log.push({ ok: false, msg: `Couldn't match a metric in: "${clause}"` });
      continue;
    }

    const rest = clause.replace(metric.re, ' ');
    const weeksMatch = rest.match(/(\d+)\s*(\+)?\s*(weeks?|wks?)/i);
    const restNoWeeks = weeksMatch ? rest.replace(weeksMatch[0], ' ') : rest;
    const numMatch = restNoWeeks.match(/-?\$?\s*(\d+(?:\.\d+)?)\s*(bps?|basis\s+points?|%|pts?)?/i);
    const dir = trendFromWords(rest);

    // Trend duration ("OAS narrowing for 3 weeks")
    if (weeksMatch && metric.key in next.trends) {
      if (dir) next.trends[metric.key] = dir;
      if (metric.key === 'oas') next.oasWeeks = Number(weeksMatch[1]);
      log.push({
        ok: true,
        msg: `${metric.key.toUpperCase()} trend → ${dir ? TREND_LABELS[metric.key][dir] : 'unchanged'} for ${weeksMatch[1]} wk`,
      });
      if (!numMatch) continue;
    }

    if (!numMatch) {
      if (dir && metric.key in next.trends) {
        next.trends[metric.key] = dir;
        log.push({ ok: true, msg: `${metric.key.toUpperCase()} trend → ${TREND_LABELS[metric.key][dir]}` });
      } else {
        log.push({ ok: false, msg: `No number found in: "${clause}"` });
      }
      continue;
    }

    const n = parseFloat(numMatch[1]);
    const unitTok = (numMatch[2] || '').toLowerCase();
    const isBps = /^b/.test(unitTok);
    const isAbsolute = /\b(is|at|to|now|=|reads?|printed|hit)\b|=/.test(rest) || (!dir && !isBps);
    const before = next[metric.key];
    let after = before;

    if (isAbsolute) {
      after = isBps ? n / 100 : n;
    } else {
      const sign = dir === 'down' ? -1 : 1;
      if (isBps) after = before + (sign * n) / 100;
      else if (metric.unit === 'usd' && unitTok === '%') after = before * (1 + (sign * n) / 100);
      else after = before + sign * n;
    }
    after = Math.round(after * 1000) / 1000;
    next[metric.key] = after;

    // A stated move also nudges the short-term direction hint (not the multi-week trend)
    const fmt = metric.unit === 'usd' ? (v) => `$${v.toFixed(2)}` : (v) => v.toFixed(2);
    log.push({ ok: true, msg: `${labelFor(metric.key)}: ${fmt(before)} → ${fmt(after)}` });
  }

  return { next, log };
}

function labelFor(key) {
  return {
    oas: 'HY OAS (%)', hyYield: 'HY Eff. Yield (%)', y2: '2Y (%)', y10: '10Y (%)',
    nav: 'PDI NAV', price: 'PDI Price', vix: 'VIX', coverage: 'Coverage (%)', leverage: 'Leverage (%)',
  }[key] || key;
}

// ---------------------------------------------------------------------------
// Regime engine
// ---------------------------------------------------------------------------
export function classify(s, d, now = new Date()) {
  const t = s.trends;
  const panicRateDrop =
    t.y2 === 'down' && (s.vix >= 28 || (t.equities === 'down' && t.oas === 'up'));
  const healthyRateDrop = (t.y2 === 'down' || t.y2 === 'flat') && !panicRateDrop && s.fed !== 'tightening';
  const oasRolling = t.oas === 'down' && s.oasWeeks >= 3 && s.oasLowerHighs;
  const oasEarlyRoll = t.oas === 'down' && !oasRolling;
  const month = now.getMonth(); // 0 = Jan
  const taxLossSeason = month === 10 || month === 11;

  const checks = [];

  checks.push({
    label: 'Junk-bond spreads turning down (narrowing for 3+ weeks)',
    status: oasRolling ? 'pass' : t.oas === 'up' ? 'fail' : 'warn',
    detail: oasRolling
      ? `Narrowing for ${s.oasWeeks} weeks with each bounce lower than the last: the classic early sign that credit markets are turning.`
      : t.oas === 'up'
      ? 'Spreads are widening — lenders are still demanding more interest from risky borrowers.'
      : oasEarlyRoll
      ? `Narrowing, but only ${s.oasWeeks} week${s.oasWeeks === 1 ? '' : 's'}${s.oasLowerHighs ? '' : ' and bounces are not yet getting lower'}: could still be noise.`
      : 'Spreads are choppy; no confirmed directional turn yet.',
  });

  checks.push({
    label: 'Short-term interest rates steady or easing, without panic',
    status: panicRateDrop ? 'fail' : t.y2 === 'up' ? 'fail' : healthyRateDrop ? 'pass' : 'warn',
    detail: panicRateDrop
      ? 'Rates are falling because investors are fleeing to safety (high fear, wider spreads, weak stocks), not because things are getting better.'
      : t.y2 === 'up'
      ? 'Short-term rates are rising, which makes PDI’s borrowing more expensive and weighs on its NAV.'
      : s.fed === 'tightening'
      ? 'Short-term rates are calm, but markets expect the Fed to stay tight, so borrowing costs won’t ease much.'
      : 'Short-term rates are steady or easing and markets are calm, which keeps PDI’s borrowing costs down.',
  });

  const deep = d.premium <= -6 || d.z <= -1;
  checks.push({
    label: 'PDI’s discount shrinking from a deep level',
    status: deep && t.discount === 'down' ? 'pass' : deep && t.discount === 'up' ? 'warn' : t.discount === 'up' ? 'fail' : deep ? 'warn' : d.premium > 5 ? 'fail' : 'warn',
    detail: deep && t.discount === 'down'
      ? `Discount ${d.premium.toFixed(1)}% is deep and starting to shrink: buyers are stepping in.`
      : deep && t.discount === 'up'
      ? `Discount is deep (${d.premium.toFixed(1)}%) but still widening: cheap, but nothing has turned it yet.`
      : deep
      ? `Discount is deep (${d.premium.toFixed(1)}%) and flat: there is a cushion, but it still needs a turn.`
      : d.premium > 5
      ? `Trading at a ${d.premium.toFixed(1)}% premium: shares already cost more than the holdings are worth, so little room for extra gains from that.`
      : `Discount ${d.premium.toFixed(1)}% is not unusually deep compared with PDI’s history.`,
  });

  checks.push({
    label: 'Value of PDI’s holdings (NAV) holding steady',
    status: t.nav === 'down' ? 'fail' : t.nav === 'up' ? 'pass' : 'warn',
    detail: t.nav === 'down'
      ? 'NAV is still falling: the bonds and loans PDI owns are losing value.'
      : t.nav === 'up'
      ? 'NAV is recovering: the holdings themselves are gaining value, not just the share price.'
      : 'NAV is flat: the losses have slowed but not reversed.',
  });

  checks.push({
    label: 'Stock-market fear in check (VIX)',
    status: s.vix < 20 ? 'pass' : s.vix < 28 ? 'warn' : 'fail',
    detail: s.vix < 20
      ? `VIX ${(+s.vix).toFixed(1)}: markets are calm, which helps riskier investments like PDI.`
      : s.vix < 28
      ? `VIX ${(+s.vix).toFixed(1)}: somewhat nervous; stocks may stay choppy while credit tries to settle.`
      : `VIX ${(+s.vix).toFixed(1)}: markets are stressed, and in stress almost everything falls together.`,
  });

  checks.push({
    label: 'Payout fully earned (coverage 100% or more)',
    status: s.coverage >= 100 ? 'pass' : s.coverage >= 90 ? 'warn' : 'fail',
    detail: s.coverage >= 100
      ? `Coverage ${s.coverage}%: the payout is fully earned from income.`
      : s.coverage >= 90
      ? `Coverage ${s.coverage}%: the fund earns a bit less than it pays out; watch PIMCO’s monthly income reports.`
      : `Coverage ${s.coverage}%: the fund earns well below what it pays out, which raises the risk of a payout cut.`,
  });

  checks.push({
    label: 'Time-of-year effects',
    status: taxLossSeason ? 'warn' : month === 0 ? 'pass' : 'neutral',
    detail: taxLossSeason
      ? 'In November and December, investors sell losing funds to cut their taxes, which can push the discount wider for reasons unrelated to the fund.'
      : month === 0
      ? 'In January that year-end selling usually fades as investors buy back in.'
      : 'No strong calendar effect right now.',
  });

  // Regime decision
  let regime;
  const stress = t.oas === 'up' || (t.y2 === 'up' && t.nav === 'down') || panicRateDrop || (t.nav === 'down' && t.discount === 'up' && s.vix >= 25);
  const constructive = oasRolling && t.y2 !== 'up' && !panicRateDrop && t.discount !== 'up' && t.nav !== 'down';

  if (stress) {
    regime = {
      key: 'bear',
      name: 'Bearish / Stress Widening',
      blurb: 'Credit markets or interest rates are still moving against PDI and the value of its holdings is exposed. Borrowed money magnifies losses, and a cheap price alone does not mean the bottom is in.',
    };
  } else if (constructive) {
    regime = {
      key: 'bull',
      name: 'Constructive Turnaround Watch',
      blurb: 'Junk-bond spreads have been narrowing for weeks, short-term rates are calm and PDI’s discount has stopped widening. This looks like past recoveries, but it is still not a guaranteed bottom.',
    };
  } else {
    regime = {
      key: 'mixed',
      name: 'Mixed / Choppy Bottoming',
      blurb: 'Some things are improving (rates or price) but the credit trend hasn’t clearly turned yet. False starts often happen at this stage.',
    };
  }

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;
  return { regime, checks, passCount, failCount, panicRateDrop, healthyRateDrop, oasRolling, taxLossSeason };
}

// ---------------------------------------------------------------------------
// Automatic mode: turn raw daily series from data.json into inputs + trends
// ---------------------------------------------------------------------------
const DAY = 864e5;
const toT = (d) => new Date(d + 'T00:00:00Z').getTime();

function lastObs(series) {
  return series && series.length ? series[series.length - 1] : null;
}
function valueDaysAgo(series, days) {
  const last = lastObs(series);
  if (!last) return null;
  const cutoff = toT(last[0]) - days * DAY;
  for (let i = series.length - 1; i >= 0; i--) if (toT(series[i][0]) <= cutoff) return series[i][1];
  return null;
}
// Group daily observations into calendar weeks (Mon–Sun)
export function weekly(series) {
  const weeks = [];
  for (const [date, v] of series || []) {
    const t = toT(date);
    const dow = (new Date(t).getUTCDay() + 6) % 7; // 0 = Monday
    const wk = t - dow * DAY;
    let w = weeks[weeks.length - 1];
    if (!w || w.wk !== wk) { w = { wk, high: v, low: v, close: v, end: date }; weeks.push(w); }
    w.high = Math.max(w.high, v); w.low = Math.min(w.low, v); w.close = v; w.end = date;
  }
  return weeks;
}
function trendOf(series, threshold, { pct = false, days = 28 } = {}) {
  const last = lastObs(series);
  const ago = valueDaysAgo(series, days);
  if (!last || ago == null) return null;
  const chg = pct ? (last[1] / ago - 1) * 100 : last[1] - ago;
  return { dir: chg > threshold ? 'up' : chg < -threshold ? 'down' : 'flat', chg };
}

export function premiumSeries(price, nav) {
  if (!price || !nav) return null;
  const navMap = new Map(nav);
  const out = [];
  for (const [d, p] of price) if (navMap.has(d)) out.push([d, (p / navMap.get(d) - 1) * 100]);
  return out.length ? out : null;
}

export function autoFromData(data, state) {
  const s = data?.series || {};
  const next = structuredClone(state);
  const applied = []; // { key, label, value, asOf }
  const note = (key, label, value, asOf) => applied.push({ key, label, value, asOf });

  const levels = [
    ['price', 'PDI price', (v) => `$${v.toFixed(2)}`],
    ['nav', 'PDI NAV', (v) => `$${v.toFixed(2)}`],
    ['oas', 'HY OAS', (v) => `${v.toFixed(2)}%`],
    ['hyYield', 'HY effective yield', (v) => `${v.toFixed(2)}%`],
    ['y2', '2Y Treasury', (v) => `${v.toFixed(2)}%`],
    ['y10', '10Y Treasury', (v) => `${v.toFixed(2)}%`],
    ['vix', 'VIX', (v) => v.toFixed(1)],
    ['sofr', 'SOFR (borrowing base)', (v) => `${v.toFixed(2)}%`],
  ];
  for (const [key, label, fmt] of levels) {
    const o = lastObs(s[key]);
    if (o) { next[key] = Math.round(o[1] * 1000) / 1000; note(key, label, fmt(o[1]), o[0]); }
  }

  // Fed expectations: 2Y relative to the effective fed funds rate
  const y2 = lastObs(s.y2), ff = lastObs(s.ff);
  if (y2 && ff) {
    const gap = y2[1] - ff[1];
    next.fed = gap < -0.25 ? 'easing' : gap > 0.25 ? 'tightening' : 'pause';
    note('fed', 'Fed expectations', `${next.fed} (2Y ${gap >= 0 ? '+' : ''}${(gap * 100).toFixed(0)} bp vs fed funds)`, y2[0]);
  }

  // Multi-week trends (4-week change vs. a noise threshold)
  const tr = [
    ['oas', s.oas, 0.15, false, (c) => `${c >= 0 ? '+' : ''}${(c * 100).toFixed(0)} bp`],
    ['hyYield', s.hyYield, 0.15, false, (c) => `${c >= 0 ? '+' : ''}${(c * 100).toFixed(0)} bp`],
    ['y2', s.y2, 0.1, false, (c) => `${c >= 0 ? '+' : ''}${(c * 100).toFixed(0)} bp`],
    ['y10', s.y10, 0.1, false, (c) => `${c >= 0 ? '+' : ''}${(c * 100).toFixed(0)} bp`],
    ['nav', s.nav, 1, true, (c) => `${c >= 0 ? '+' : ''}${c.toFixed(1)}%`],
    ['equities', s.spx, 2, true, (c) => `${c >= 0 ? '+' : ''}${c.toFixed(1)}%`],
  ];
  for (const [key, ser, th, pct, fmt] of tr) {
    const t = trendOf(ser, th, { pct });
    if (t) { next.trends[key] = t.dir; note(`trend.${key}`, `${TREND_LABELS_SHORT[key]} 4-wk trend`, `${TREND_LABELS[key][t.dir]} (${fmt(t.chg)})`, lastObs(ser)[0]); }
  }

  // Discount trend: premium falling = discount widening ('up' = worse)
  const prem = premiumSeries(s.price, s.nav);
  const pt = trendOf(prem, 1);
  if (pt) {
    next.trends.discount = pt.dir === 'down' ? 'up' : pt.dir === 'up' ? 'down' : 'flat';
    note('trend.discount', 'Discount 4-wk trend', `${TREND_LABELS.discount[next.trends.discount]} (${pt.chg >= 0 ? '+' : ''}${pt.chg.toFixed(1)} pts)`, lastObs(prem)[0]);
  }

  // OAS structure: weeks since the 12-week extreme, and whether weekly highs are stepping down
  const wk = weekly(s.oas).slice(-12);
  if (wk.length >= 4) {
    const dir = next.trends.oas;
    let weeks = 0;
    if (dir === 'down') {
      const peakIdx = wk.reduce((m, w, i) => (w.high >= wk[m].high ? i : m), 0);
      weeks = wk.length - 1 - peakIdx;
    } else if (dir === 'up') {
      const lowIdx = wk.reduce((m, w, i) => (w.low <= wk[m].low ? i : m), 0);
      weeks = wk.length - 1 - lowIdx;
    }
    const h = wk.slice(-3).map((w) => w.high);
    const lowerHighs = h.length === 3 && h[2] < h[1] && h[1] < h[0];
    next.oasWeeks = weeks;
    next.oasLowerHighs = lowerHighs;
    note('oasWeeks', 'OAS trend age', `${weeks} wk${weeks === 1 ? '' : 's'} since 12-wk ${dir === 'up' ? 'low' : 'high'}`, wk.at(-1).end);
    note('oasLowerHighs', 'OAS lower highs', lowerHighs ? `yes (${h.map((x) => x.toFixed(2)).join(' → ')})` : `no (${h.map((x) => x.toFixed(2)).join(' → ')})`, wk.at(-1).end);
  }

  return { next, applied };
}

const TREND_LABELS_SHORT = { oas: 'HY OAS', hyYield: 'HY yield', y2: '2Y', y10: '10Y', nav: 'NAV', equities: 'S&P 500' };

// Weekly closing table for the live-data panel
export function weeklyTable(data, n = 8) {
  const s = data?.series || {};
  const prem = premiumSeries(s.price, s.nav);
  const cols = { price: s.price, nav: s.nav, premium: prem, oas: s.oas, hyYield: s.hyYield, y2: s.y2, y10: s.y10, vix: s.vix };
  const base = weekly(s.oas || s.y2 || s.price || []);
  return base.slice(-n).reverse().map((w) => {
    const row = { end: w.end };
    for (const [k, ser] of Object.entries(cols)) {
      const wks = weekly(ser || []);
      const match = wks.find((x) => x.wk === w.wk);
      row[k] = match ? match.close : null;
    }
    return row;
  });
}

// ---------------------------------------------------------------------------
// Market what-if: move HY OAS, HY yield, 2Y and 10Y and estimate PDI's price
// All moves are stored as deltas (bp) from today's readings so the sliders
// follow the live data automatically.
// ---------------------------------------------------------------------------
export const WHATIF_DEFAULTS = {
  dOas: 0, dHy: 0, d2: 0, d10: 0, // bp
  linked: true, // HY yield = OAS + Treasury blend
  tsyWeight2: 0.5, // share of the Treasury move taken from the 2Y (rest from the 10Y)
  discSens: 3, // discount widens this many pts per +100 bp of OAS (0 = hold discount fixed)
  spreadDur: 3.5,
  rateDur: 2.5,
};

export function whatIf(s, d, w) {
  const tsyBlend = w.tsyWeight2 * w.d2 + (1 - w.tsyWeight2) * w.d10; // bp
  const dHy = w.linked ? w.dOas + tsyBlend : w.dHy; // bp
  const dTsyPart = dHy - w.dOas; // the part of the HY yield move that came from Treasuries
  const lev = d.equityMultiplier;

  const spreadNavPct = -w.spreadDur * (w.dOas / 100) * lev;
  const rateNavPct = -w.rateDur * (dTsyPart / 100) * lev;
  const navPct = spreadNavPct + rateNavPct;
  const newNav = s.nav * (1 + navPct / 100);

  const newPrem = d.premium - w.discSens * (w.dOas / 100);
  const newPrice = newNav * (1 + newPrem / 100);
  const dPrice = newPrice - s.price;

  // Split the $ change into its three sources
  const priceAtOldPrem = (nav) => nav * (1 + d.premium / 100);
  const spread$ = priceAtOldPrem(s.nav * (1 + spreadNavPct / 100)) - s.price;
  const rate$ = priceAtOldPrem(s.nav * (1 + navPct / 100)) - s.price - spread$;
  const disc$ = dPrice - spread$ - rate$;

  // Funding: borrowing reprices off short rates; effect on yearly income per share
  const borrowedPerShare = s.nav * (lev - 1);
  const fundingIncome$ = -(w.d2 / 10000) * borrowedPerShare;
  const fundingPctOfDist = d.annualDist > 0 ? (fundingIncome$ / d.annualDist) * 100 : 0;

  return {
    levels: {
      oas: s.oas + w.dOas / 100,
      hyYield: s.hyYield + dHy / 100,
      y2: s.y2 + w.d2 / 100,
      y10: s.y10 + w.d10 / 100,
    },
    dHy, dTsyPart, navPct, newNav, newPrem, newPrice, dPrice,
    pricePct: (dPrice / s.price) * 100,
    totalReturn12m: (dPrice / s.price) * 100 + d.distYieldPrice,
    spread$, rate$, disc$, fundingIncome$, fundingPctOfDist,
    newDistYield: newPrice > 0 ? (d.annualDist / newPrice) * 100 : 0,
  };
}

export const WHATIF_PRESETS = [
  { name: 'Today', v: { dOas: 0, d2: 0, d10: 0, dHy: 0 } },
  { name: 'Credit relief', note: 'OAS −75 bp', v: { dOas: -75, d2: 0, d10: 0, dHy: -75 } },
  { name: 'Fed cuts', note: '2Y −50, 10Y −25', v: { dOas: -15, d2: -50, d10: -25, dHy: -52 } },
  { name: 'Soft landing', note: 'OAS −50, 2Y −30', v: { dOas: -50, d2: -30, d10: -10, dHy: -70 } },
  { name: 'Risk-off', note: 'OAS +150, 2Y −40', v: { dOas: 150, d2: -40, d10: -30, dHy: 115 } },
  { name: 'Rates shock', note: '2Y +50, 10Y +60', v: { dOas: 25, d2: 50, d10: 60, dHy: 80 } },
  { name: '2020-style panic', note: 'OAS +400', v: { dOas: 400, d2: -100, d10: -80, dHy: 310 } },
];

// ---------------------------------------------------------------------------
// Outlook: a statistical range for PDI's price at future horizons.
// NOT a forecast. Centre = today's price adjusted for (a) NAV drift from the
// payout running ahead of / behind income and (b) the discount drifting part
// way back to its recent average. Spread = recent realised volatility,
// widening with the square root of time (lognormal).
// ---------------------------------------------------------------------------
const Z = { p10: -1.2816, p25: -0.6745, p75: 0.6745, p90: 1.2816 };

function normCdf(x) {
  // Abramowitz–Stegun approximation
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function realisedVol(priceSeries, days = 252) {
  if (!priceSeries || priceSeries.length < 30) return null;
  const px = priceSeries.slice(-(days + 1)).map((r) => r[1]);
  const rets = [];
  for (let i = 1; i < px.length; i++) rets.push(Math.log(px[i] / px[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const v = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(v * 252) * 100; // annualised %
}

export const OUTLOOK_DEFAULTS = { volMode: 'auto', vol: 18, volFloor: 12, halfLifeMo: 6, useReversion: true, useCoverage: true };

export function outlook(s, d, data, opts) {
  const o = { ...OUTLOOK_DEFAULTS, ...(opts || {}) };
  const series = data?.series || {};
  const auto = realisedVol(series.price);
  const volPct = o.volMode === 'auto' ? Math.max(auto ?? o.vol, o.volFloor) : o.vol;
  const floored = o.volMode === 'auto' && auto != null && auto < o.volFloor;
  const sigma = volPct / 100;

  const prem = premiumSeries(series.price, series.nav);
  const recent = prem ? prem.slice(-252) : null;
  const avgPrem = recent && recent.length > 40 ? recent.reduce((a, r) => a + r[1], 0) / recent.length : s.histMeanPrem;

  // NAV drift per year from coverage (payout not earned comes out of NAV, extra income adds to it)
  const navDriftYr = o.useCoverage ? ((s.coverage - 100) / 100) * (d.distYieldNav / 100) : 0;

  const at = (hYears) => {
    const navFactor = Math.exp(navDriftYr * hYears);
    const premH = o.useReversion ? avgPrem + (d.premium - avgPrem) * 0.5 ** ((hYears * 12) / o.halfLifeMo) : d.premium;
    const center = s.price * navFactor * ((1 + premH / 100) / (1 + d.premium / 100));
    const sd = sigma * Math.sqrt(hYears);
    const q = (z) => center * Math.exp(z * sd);
    const payouts = s.monthlyDist * Math.round(hYears * 12);
    const probUp = hYears > 0 && sd > 0 ? 1 - normCdf(Math.log(s.price / center) / sd) : 0.5;
    const probUpTR = hYears > 0 && sd > 0 ? 1 - normCdf(Math.log(Math.max(0.01, s.price - payouts) / center) / sd) : 0.5;
    return { h: hYears, center, p10: q(Z.p10), p25: q(Z.p25), p75: q(Z.p75), p90: q(Z.p90), premH, payouts, probUp, probUpTR };
  };

  const horizons = [
    { key: '1M', label: '1 month', h: 1 / 12 },
    { key: '3M', label: '3 months', h: 3 / 12 },
    { key: '6M', label: '6 months', h: 6 / 12 },
    { key: '1Y', label: '1 year', h: 1 },
  ].map((x) => ({ ...x, ...at(x.h) }));

  const fan = [];
  for (let m = 0; m <= 12; m++) fan.push(at(m / 12));

  return { volPct, autoVol: auto, floored, avgPrem, navDriftYr, horizons, fan, opts: o };
}

// ---------------------------------------------------------------------------
// Long-run HY spread percentile. FRED keeps only 3 years of ICE data, which is
// too short (a calm stretch makes normal spreads look "extreme"). This uses a
// lognormal curve fitted to two published long-run facts for the ICE BofA US
// HY OAS: a 1997-2025 monthly average of 5.23% (Fridson) and 3.27% sitting at
// the 18th percentile of weekly data since 1997. Fitted median 4.8%, log-sd 0.42.
// It is an approximation, not the exact historical distribution.
// ---------------------------------------------------------------------------
export function longRunOasPct(oasPct) {
  if (!(oasPct > 0)) return null;
  const z = (Math.log(oasPct) - Math.log(4.8)) / 0.42;
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}
