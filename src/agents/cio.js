// ---------------------------------------------------------------------------
// Orchestration: independent investigations → challenge round → chief's
// synthesis, scores, alerts, history and accuracy.
// ---------------------------------------------------------------------------
import { AGENTS } from './agents.js';
import { HELPERS } from './helpers.js';
import { view, freshness, DAY, iso, idxAt } from './store.js';
import { clamp, mean, std, bp, pc, longDate } from './lib.js';
import { FUND_FACTS, FOMC_2027, FOMC_SOURCE } from './facts.js';
import { callOf, CALL_RULES } from './calls.js';

export const ALL_AGENTS = [...AGENTS, ...HELPERS];
const byId = Object.fromEntries(ALL_AGENTS.map((a) => [a.id, a]));

// ---------------------------------------------------------------------------
// Phase 1: every agent investigates on its own, with a restricted data view
// ---------------------------------------------------------------------------
export function investigate(store, t, ctx, skip = []) {
  const out = {};
  if (!ctx.names) ctx.names = Object.fromEntries(ALL_AGENTS.map((a) => [a.id, a.short]));
  for (const a of ALL_AGENTS) {
    if (skip.includes(a.id)) continue;
    const v = view(store, t, a.uses, a.id);
    let rep;
    try { rep = a.run(v, ctx); } catch (e) { rep = { score: null, reversal: null, direction: 0, headline: `Agent error: ${e.message}`, steps: [], findings: [], missing: [], ev: {}, error: String(e.message) }; }
    const fr = freshness(store, a.uses.filter((k) => !k.startsWith('H:') && !k.startsWith('b_')), t);
    const avail = fr.length ? fr.filter((f) => f.status === 'fresh').length / fr.length : 1;
    const conf = clamp(0.35 + 0.65 * avail - 0.04 * (rep.missing?.length || 0), 0.1, 1);
    out[a.id] = { ...rep, uses: a.uses, id: a.id, n: a.n, name: a.name, short: a.short, perspective: a.perspective, reliability: a.reliability, cluster: a.cluster, group: a.group, helper: !!a.helper, freshness: fr, confidence: conf, confidence0: conf, challengesIn: [], challengesOut: [] };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 2: agents challenge each other's conclusions using their own evidence
// ---------------------------------------------------------------------------
const RULES = [
  (R) => {
    const d = R.distribution, val = R.valuation;
    if (!d || !val || !(d.ev.coverage < 85) || !(val.ev.zAll < -0.7 || val.direction > 0)) return null;
    return { from: 'distribution', to: 'valuation', strength: 0.7, claim: 'PDI looks cheap / is improving', objection: `The discount may be a value trap: only about ${d.ev.coverage.toFixed(0)}% of the payout is earned, so the market may be pricing in a cut.` };
  },
  (R) => {
    const tq = R.technical; if (!tq || tq.ev.belowMa200 == null) return null;
    const out = [];
    for (const id of ['credit', 'spreads', 'valuation', 'portfolio']) {
      const x = R[id]; if (!x) continue;
      if (x.direction > 0 && tq.ev.belowMa200) out.push({ from: 'technical', to: id, strength: 0.4, claim: 'conditions are improving', objection: 'Not confirmed by price: PDI is still below its 200-day average.' });
      if (x.direction < 0 && (tq.ev.div || (tq.ev.macdUp && tq.ev.above?.length >= 3))) out.push({ from: 'technical', to: id, strength: 0.35, claim: 'conditions are deteriorating', objection: `Price momentum is already turning up${tq.ev.div ? ' (bullish divergence)' : ''}; markets often bottom before the data do.` });
    }
    return out;
  },
  (R) => {
    const r = R.rates, c = R.credit; if (!r || !c || c.direction <= 0) return null;
    if ((r.ev.dSofr ?? 0) > 0.15 || (r.ev.d2 ?? 0) > 0.15) return { from: 'rates', to: 'credit', strength: 0.5, claim: 'credit is improving', objection: `Short rates are rising (2Y ${bp(r.ev.d2)}, SOFR ${bp(r.ev.dSofr)}), which squeezes a leveraged fund’s income even as spreads improve.` };
    return null;
  },
  (R) => {
    const p = R.portfolio, c = R.credit; if (!p || !c || c.direction >= 0) return null;
    if (c.ev.conc === 'low-quality' || p.ev.hurtW < 25) {
      const corp = FUND_FACTS.allocation.slices.corporate + FUND_FACTS.allocation.slices.preferred;
      return { from: 'portfolio', to: 'credit', strength: 0.5, claim: 'junk-bond weakness threatens PDI', objection: c.ev.conc === 'low-quality' ? `The strain is in CCC corporates; PDI holds about ${corp.toFixed(0)}% in corporate bonds and preferreds (rating mix not verified), so direct exposure looks limited.` : `Only about ${p.ev.hurtW.toFixed(0)}% of PDI sits in pressured segments.` };
    }
    return null;
  },
  (R) => {
    const e = R.early; if (!e || (e.ev.warnings?.length || 0) < 3) return null;
    return ['credit', 'spreads', 'valuation', 'technical', 'portfolio', 'macro'].filter((id) => R[id]?.direction > 0).map((id) => ({ from: 'early', to: id, strength: 0.5, claim: 'conditions are improving', objection: `${e.ev.warnings.length} early-warning checks are flashing (${e.ev.warnings.slice(0, 3).map((w) => w.name.replace('?', '').toLowerCase()).join('; ')}).` }));
  },
  (R) => {
    const s = R.skeptic; if (!s || s.ev.broad == null) return null;
    const out = [];
    if (s.ev.broad === false) for (const id of ['credit', 'spreads']) if (R[id]?.direction < 0) out.push({ from: 'skeptic', to: id, strength: 0.6, claim: 'credit is deteriorating', objection: `Only ${s.ev.broadN} of ${s.ev.tested} checks outside junk bonds confirm stress; this may be a junk-specific or technical move, not a broad credit problem.` });
    if (s.ev.broad === true) for (const id of ['credit', 'spreads', 'valuation', 'technical']) if (R[id]?.direction > 0) out.push({ from: 'skeptic', to: id, strength: 0.5, claim: 'a recovery is under way', objection: `${s.ev.broadN} of ${s.ev.tested} wider stress gauges are still flashing.` });
    return out;
  },
  (R) => {
    const p = R.pattern; if (!p || p.ev.median == null || !p.ev.n) return null;
    const ps = p.ev.median > 2 ? 1 : p.ev.median < -2 ? -1 : 0;
    if (!ps) return null;
    return ['credit', 'valuation'].filter((id) => R[id] && R[id].direction === -ps).map((id) => ({ from: 'pattern', to: id, strength: 0.35, claim: R[id].direction > 0 ? 'conditions are improving' : 'conditions are deteriorating', objection: `In the ${p.ev.n} most similar past situations, junk bonds were ${ps > 0 ? 'higher' : 'lower'} 6 months later (median ${pc(p.ev.median)}).` }));
  },
  (R) => {
    const l = R.leverage; if (!l || !(l.ev.m > 1.45) || !(l.ev.liquidityScore < 40)) return null;
    return ['portfolio', 'credit'].filter((id) => R[id] && R[id].direction >= 0).map((id) => ({ from: 'leverage', to: id, strength: 0.4, claim: 'risk is contained', objection: `Leverage magnifies any loss about ${l.ev.m.toFixed(2)}× and liquidity gauges are tight, so even limited exposure can hurt.` }));
  },
  (R) => {
    const c = R.conflicts; if (!c?.ev.conflicts?.length) return null;
    const map = { 'PDI price vs junk-bond spreads': ['technical', 'valuation'], 'PDI NAV vs junk-bond spreads': ['portfolio'], 'Stocks vs credit': ['macro'], 'Junk vs investment grade': ['credit'], 'PDI price vs NAV': ['valuation'] };
    return c.ev.conflicts.flatMap((x) => (map[x.name] || []).filter((id) => R[id]).map((id) => ({ from: 'conflicts', to: id, strength: 0.35, claim: firstSentence(R[id].headline).replace(/\.$/, ''), objection: x.text })));
  },
  (R) => {
    const m = R.macro, c = R.credit; if (!m || !c) return null;
    if (c.direction > 0 && (m.ev.sahm ?? 0) >= 0.5) return { from: 'macro', to: 'credit', strength: 0.6, claim: 'credit is improving', objection: `The real-time Sahm recession indicator is ${m.ev.sahm.toFixed(2)}; spreads rarely stay calm into a recession.` };
    if (c.direction < 0 && m.direction > 0) return { from: 'macro', to: 'credit', strength: 0.35, claim: 'credit is deteriorating', objection: 'The economy shows no recession signal (jobs and claims steady), so spread widening may be technical or sentiment-driven.' };
    return null;
  },
  (R) => {
    const c = R.credit, tq = R.technical; if (!c || !tq || tq.direction <= 0 || !((c.ev.dS ?? 0) > 0.15)) return null;
    return { from: 'credit', to: 'technical', strength: 0.5, claim: 'the chart is improving', objection: `The bounce isn’t backed by credit: spreads widened ${bp(c.ev.dS)} in 4 weeks.` };
  },
  (R) => {
    const val = R.valuation, d = R.distribution; if (!val || !d || d.direction > 0 || !(val.ev.zAll < -1.5)) return null;
    return { from: 'valuation', to: 'distribution', strength: 0.3, claim: 'the payout is at risk', objection: `The market may already price that in: the discount is ${val.ev.zAll.toFixed(1)} standard deviations below normal.` };
  },
];

// Challenges from the agents added after the external review
RULES.push(
  (R) => {
    const q = R.quality; if (!q?.ev?.bad?.length) return null;
    const bad = new Set(q.ev.bad);
    return Object.values(R).filter((x) => x.id !== 'quality' && x.uses?.some((k) => bad.has(k))).map((x) => {
      const keys = x.uses.filter((k) => bad.has(k));
      return { from: 'quality', to: x.id, strength: 0.5, claim: firstSentence(x.headline).replace(/\.$/, ''), objection: `Part of this conclusion rests on data that is stale, missing, conflicting or unusual today (${keys.map((k) => q.ev.status[k]?.note ? `${k}: ${q.ev.status[k].note}` : k).join('; ')}).` };
    });
  },
  (R) => {
    const q = R.quality, d = R.distribution; if (!q || !d || !q.ev.oldManual?.some((m) => m.name.startsWith('Payout'))) return null;
    const m = q.ev.oldManual.find((x) => x.name.startsWith('Payout'));
    return { from: 'quality', to: 'distribution', strength: 0.4, claim: 'the payout coverage figure', objection: `The verified coverage figure is ${m.age} days old; PIMCO publishes monthly, so a newer number likely exists.` };
  },
  (R) => {
    const r = R.referee; if (!r?.ev) return null;
    const ids = [...new Set([...(r.ev.poor || []), ...(r.ev.hurts || [])])].filter((id) => R[id]);
    return ids.map((id) => {
      const rec = r.ev.records?.find((x) => x.id === id);
      return { from: 'referee', to: id, strength: 0.4, claim: firstSentence(R[id].headline).replace(/\.$/, ''), objection: rec ? `Over the replay period this agent’s calls matched PDI’s next-60-day result only ${Math.round(rec.hitRate * 100)}% of the time (${rec.calls} calls).` : 'Removing this agent made past calls more accurate.' };
    });
  },
  (R) => {
    const br = R.baserate; if (!br?.ev) return null;
    const r = br.ev.cond ?? br.ev.base; if (r == null) return null;
    const dir = r >= 0.7 ? 1 : r <= 0.35 ? -1 : 0; if (!dir) return null;
    return ['credit', 'spreads', 'valuation', 'technical'].filter((id) => R[id]?.direction === -dir).map((id) => ({ from: 'baserate', to: id, strength: 0.35, claim: R[id].direction > 0 ? 'conditions are improving' : 'conditions are deteriorating', objection: `From situations like today, PDI ${dir > 0 ? 'beat' : 'trailed'} cash over 60 trading days ${Math.round((dir > 0 ? r : 1 - r) * 100)}% of the time. The opposite view needs strong evidence.` }));
  },
);

export function challengeRound(R) {
  const all = [];
  for (const rule of RULES) {
    let res; try { res = rule(R); } catch { res = null; }
    if (!res) continue;
    for (const c of [].concat(res)) if (c && R[c.from] && R[c.to]) all.push(c);
  }
  for (const c of all) {
    const ch = R[c.from], tg = R[c.to];
    const attack = ch.reliability * ch.confidence * c.strength;
    const defense = tg.reliability * tg.confidence;
    // The target answers with its strongest piece of evidence in its own direction
    const best = (tg.steps || []).filter((s) => s.sign === tg.direction && tg.direction !== 0)[0] || (tg.steps || [])[0];
    c.response = best ? `${tg.short} maintains: ${best.a}` : `${tg.short} has no further evidence.`;
    c.verdict = attack >= 0.22 * defense + 0.1 ? 'upheld' : attack >= 0.12 ? 'partly upheld' : 'rejected';
    c.weight = attack;
    c.fromName = ch.short; c.toName = tg.short;
    const cut = c.verdict === 'upheld' ? 0.5 * c.strength : c.verdict === 'partly upheld' ? 0.2 * c.strength : 0;
    tg.confidence = clamp(tg.confidence * (1 - cut), 0.1, 1);
    tg.challengesIn.push(c); ch.challengesOut.push(c);
  }
  return all;
}

// ---------------------------------------------------------------------------
// Phase 3: the chief combines the evidence
// ---------------------------------------------------------------------------
export const HEALTH_WEIGHTS = [
  ['Credit market conditions', 25, [['credit', 0.6], ['spreads', 0.4]]],
  ['PDI portfolio health', 20, [['portfolio', 0.7], ['mortgage', 0.3]]],
  ['Distribution sustainability', 15, [['distribution', 1]]],
  ['NAV and valuation', 15, [['valuation', 1]]],
  ['Interest rates and funding', 10, [['rates', 0.5], ['leverage', 0.5]]],
  ['Market momentum', 10, [['technical', 1]]],
  ['Liquidity conditions', 5, [['leverage:liq', 1]]],
];
export const HEALTH_CLASSES = [[80, 'Strong'], [65, 'Healthy'], [50, 'Mixed'], [35, 'Weak'], [0, 'Severe deterioration']];
export const REVERSAL_CLASSES = [[85, 'Broad-based recovery evidence'], [70, 'Strong reversal evidence'], [50, 'Potential reversal'], [25, 'Early stabilization'], [0, 'No meaningful reversal evidence']];
export const classOf = (s, C) => (s == null || !Number.isFinite(s) ? '—' : (C.find(([th]) => s >= th) || C.at(-1))[1]);
// How much to trust each independent line of evidence (agents in one cluster share data, so they count once)
export const CLUSTER_RELIABILITY = { baserate: 0.45, credit: 0.9, fund: 0.6, portfolio: 0.55, mortgage: 0.45, rates: 0.5, technical: 0.3, macro: 0.5, history: 0.35, early: 0.6, skeptic: 0.5 };

export function scores(R) {
  let tot = 0, wsum = 0;
  const parts = HEALTH_WEIGHTS.map(([name, w, members]) => {
    let s = 0, c = 0;
    for (const [id, mw] of members) {
      const rep = id === 'leverage:liq' ? (R.leverage ? { score: R.leverage.ev.liquidityScore, confidence: R.leverage.confidence } : null) : R[id];
      if (!rep || rep.score == null) continue;
      s += rep.score * mw * rep.confidence; c += mw * rep.confidence;
    }
    const val = c ? s / c : null;
    if (val != null) { tot += val * w * Math.min(1, c * 1.2); wsum += w * Math.min(1, c * 1.2); }
    return { name, weight: w, score: val == null ? null : Math.round(val), members: members.map(([id]) => id.split(':')[0]) };
  });
  const health = wsum ? Math.round(tot / wsum) : null;
  // Reversal: one vote per independent cluster, weighted by reliability and confidence
  const clusters = {};
  for (const r of Object.values(R)) {
    if (r.reversal == null || !Number.isFinite(r.reversal) || !r.cluster || !CLUSTER_RELIABILITY[r.cluster]) continue;
    (clusters[r.cluster] ||= []).push(r);
  }
  let rs = 0, rw = 0;
  const cl = Object.entries(clusters).map(([k, reps]) => {
    const c = mean(reps.map((x) => x.confidence));
    const val = reps.reduce((s, x) => s + x.reversal * x.confidence, 0) / reps.reduce((s, x) => s + x.confidence, 0);
    const w = CLUSTER_RELIABILITY[k] * c;
    rs += val * w; rw += w;
    return { cluster: k, value: val, weight: w, agents: reps.map((x) => x.id) };
  });
  const reversal = rw ? Math.round((rs / rw) * 100) : null;
  return { health, parts, reversal, clusters: cl };
}

function agreement(R) {
  const dirs = Object.values(R).filter((r) => r.score != null || r.direction !== 0).map((r) => r.direction);
  const up = dirs.filter((d) => d > 0).length, dn = dirs.filter((d) => d < 0).length;
  return { up, dn, flat: dirs.length - up - dn, n: dirs.length, split: dirs.length ? Math.min(up, dn) / dirs.length : 0 };
}

function narrative(R, sc, ag) {
  const c = R.credit, p = R.portfolio, l = R.leverage, s = R.skeptic, d = R.distribution, r = R.rates;
  const out = [];
  if (c) out.push(c.headline.split(' Phase:')[0].trim());
  if (r && Math.abs(r.ev.d10 ?? 0) >= 0.15) out.push(`Treasury yields are ${r.ev.d10 > 0 ? 'rising' : 'falling'} (10Y ${bp(r.ev.d10)}), ${r.ev.kind?.startsWith('bear') ? 'which hurts bond values' : 'which affects NAV through duration'}.`);
  if (p) {
    const corp = FUND_FACTS.allocation.slices.corporate + FUND_FACTS.allocation.slices.preferred;
    if (c?.ev.conc === 'low-quality') out.push(`PDI’s direct exposure to that segment looks limited: about ${corp.toFixed(0)}% of holdings are corporate bonds and preferreds, according to its latest available holdings (${longDate(FUND_FACTS.allocation.asOf)}).`);
    else out.push(p.headline);
  }
  if (l) out.push(l.ev.liquidityScore < 40 ? `Leverage (${(l.ev.L * 100).toFixed(1)}%) could amplify the damage while liquidity is tight.` : `Leverage (${(l.ev.L * 100).toFixed(1)}%) magnifies moves about ${l.ev.m.toFixed(2)}×, but funding markets look orderly.`);
  if (s) out.push(s.headline);
  let verdict;
  const deteriorating = (c?.direction ?? 0) < 0 || ag.dn > ag.up + 2;
  if (deteriorating && s?.ev.broad === false) verdict = 'Current evidence suggests moderate risk rather than broad credit deterioration.';
  else if (deteriorating && s?.ev.broad) verdict = 'Current evidence points to broad credit deterioration.';
  else if (sc.reversal >= 50) verdict = `Evidence for a recovery is building (${classOf(sc.reversal, REVERSAL_CLASSES).toLowerCase()}).`;
  else verdict = `Overall credit health is ${classOf(sc.health, HEALTH_CLASSES).toLowerCase()}, with no decisive turn either way.`;
  out.push(verdict);
  if (d && d.ev.coverage < 90) out.push(`Separately, PDI’s own payout is only about ${d.ev.coverage.toFixed(0)}% earned on the latest verified figures, a fund-specific risk the market data can’t fix.`);
  return out.join(' ');
}

export function report(store, t, ctx, skip = []) {
  const R = investigate(store, t, ctx, skip);
  const challenges = challengeRound(R);
  const sc = scores(R);
  const ag = agreement(R);
  const missing = [...new Set(Object.values(R).flatMap((r) => r.missing || []))];
  const staleMap = new Map();
  for (const r of Object.values(R)) for (const f of r.freshness) if (f.status !== 'fresh') { const e = staleMap.get(f.key) || { ...f, agents: [] }; e.agents.push(r.short); staleMap.set(f.key, e); }
  const stale = [...staleMap.values()];
  const coverage = mean(Object.values(R).filter((r) => !r.helper || r.id === 'early').map((r) => r.confidence0));
  const confidence = clamp(coverage * (1 - ag.split * 0.8) * (1 - 0.05 * (R.conflicts?.ev.conflicts?.length || 0)), 0.05, 1);
  const findings = Object.values(R).flatMap((r) => (r.steps || []).filter((x) => x.sign).map((x) => ({ ...x, agent: r.short, agentId: r.id, w: r.reliability * r.confidence })));
  const top = (sign) => findings.filter((f) => f.sign === sign).sort((a, b) => b.w - a.w).filter((f, i, arr) => arr.findIndex((g) => g.agentId === f.agentId) === i).slice(0, 5);
  const call = callOf(sc.health, sc.reversal);
  return {
    t, date: iso(t), agents: R, challenges, ...sc, call, callRules: CALL_RULES,
    healthClass: classOf(sc.health, HEALTH_CLASSES), reversalClass: classOf(sc.reversal, REVERSAL_CLASSES),
    agreement: ag, confidence, missing, stale, improving: top(1), deteriorating: top(-1),
    narrative: narrative(R, sc, ag) + ` Today’s call: ${call === 'constructive' ? 'Constructive' : call === 'bearish' ? 'Cautious' : 'Neutral'}${call === 'neutral' ? ' (no strong signal either way)' : ''}. It will be graded on PDI’s total return versus cash over the next 20, 60 and 120 trading days.` + (R.quality?.ev?.bad?.length ? ` Data note: ${R.quality.ev.bad.length} key figure${R.quality.ev.bad.length > 1 ? 's are' : ' is'} stale, missing or unverified today, which lowers confidence.` : ''),
  };
}

// ---------------------------------------------------------------------------
// History, confirmation, changes and alerts
// ---------------------------------------------------------------------------
export function tradingDays(store, tEnd, n) {
  const s = store.S.oas || store.S.price;
  if (!s) return [tEnd];
  const i = idxAt(s, tEnd);
  return s.slice(Math.max(0, i - n + 1), i + 1).map((x) => x.t);
}

export function intelligence(store, ctx, { days = 70, weeks = 110 } = {}) {
  const tNow = store.tNow;
  const now = report(store, tNow, ctx);
  const daily = tradingDays(store, tNow, days).slice(0, -1).map((t) => slim(report(store, t, ctx, ['pattern', 'stress'])));
  daily.push(slim(now));
  const weekly = [];
  for (let k = weeks; k >= 1; k--) {
    const t = tNow - k * 7 * DAY;
    weekly.push(slim(report(store, t, ctx, ['pattern', 'stress'])));
  }
  weekly.push(slim(now));
  const conf = (arr, key, th) => { let n = 0; for (let i = arr.length - 1; i >= 0 && arr[i][key] != null && arr[i][key] >= th; i--) n++; return n; };
  const revTh = REVERSAL_CLASSES.find(([th]) => now.reversal >= th)?.[0] ?? 0;
  now.confirmation = {
    reversalDays: conf(daily, 'reversal', Math.max(25, revTh)),
    reversalConfirmed: revTh >= 25 && conf(daily, 'reversal', revTh) >= 10,
  };
  now.alerts = alerts(store, now, daily, ctx);
  now.accuracy = accuracy(store, weekly);
  return { now, daily, weekly };
}

function slim(r) {
  return { date: r.date, t: r.t, health: r.health, reversal: r.reversal, confidence: r.confidence, dirs: Object.fromEntries(Object.values(r.agents).map((a) => [a.id, a.direction])), scoresBy: Object.fromEntries(Object.values(r.agents).map((a) => [a.id, a.score])), headlines: Object.fromEntries(Object.values(r.agents).map((a) => [a.id, a.headline])), ev: { credit: r.agents.credit?.ev, valuation: r.agents.valuation?.ev, leverage: r.agents.leverage?.ev } };
}

const firstSentence = (s) => (s.match(/^.*?[.!?](?=\s|$)/) || [s])[0];

export function changesSince(now, prev) {
  if (!prev) return [];
  const out = [];
  if (now.health != null && prev.health != null && now.health !== prev.health) out.push({ text: `Credit Health ${now.health > prev.health ? 'up' : 'down'} ${Math.abs(now.health - prev.health)} (from ${prev.health} to ${now.health}).`, sign: Math.sign(now.health - prev.health) });
  if (now.reversal != null && prev.reversal != null && now.reversal !== prev.reversal) out.push({ text: `Reversal Conditions ${now.reversal > prev.reversal ? 'up' : 'down'} ${Math.abs(now.reversal - prev.reversal)} (from ${prev.reversal} to ${now.reversal}).`, sign: Math.sign(now.reversal - prev.reversal) });
  for (const a of Object.values(now.agents)) {
    const p = prev.dirs?.[a.id];
    if (p == null || p === a.direction) continue;
    const w = (d) => (d > 0 ? 'improving' : d < 0 ? 'deteriorating' : 'stable/mixed');
    out.push({ text: `${a.short}: changed from ${w(p)} to ${w(a.direction)}. ${firstSentence(a.headline)}`, sign: Math.sign(a.direction - p) });
  }
  return out;
}

function alerts(store, now, daily, ctx) {
  const A = now.agents, out = [];
  const agreeing = (dir) => Object.values(A).filter((a) => a.direction === dir).map((a) => a.short);
  // Held on at least 3 of the last 5 trading days → confirmed
  const held = (fn) => { const last = daily.slice(-5); return last.filter((d) => { try { return fn(d); } catch { return false; } }).length >= 3; };
  const push = (o) => out.push({ ...o, agree: agreeing(o.dir), disagree: agreeing(-o.dir) });
  const c = A.credit?.ev || {};
  const d5 = (() => { const prev = daily.at(-6); return prev?.ev?.credit?.oas != null && c.oas != null ? c.oas - prev.ev.credit.oas : null; })();
  if ((d5 ?? 0) >= 0.25 || (c.dS ?? 0) >= 0.5) push({ level: 'warning', dir: -1, title: 'Credit spreads widened sharply', what: `HY spread ${bp(d5)} in a week, ${bp(c.dS)} in 4 weeks.`, why: 'Wider spreads cut the value of PDI’s credit holdings, and leverage magnifies it.', data: 'ICE BofA HY OAS (FRED)', confirmed: held((d) => (d.ev.credit?.dS ?? 0) >= 0.25) });
  if (c.peak != null && c.oas != null && c.peak - c.oas >= 0.3 && (c.dS ?? 0) < 0) push({ level: 'good', dir: 1, title: 'Credit spreads reversed and tightened', what: `HY spread ${bp(c.oas - c.peak)} from its 6-month peak of ${c.peak.toFixed(2)}%.`, why: 'Tightening after a peak is the earliest market sign of a credit turn.', data: 'ICE BofA HY OAS (FRED)', confirmed: held((d) => d.ev.credit && d.ev.credit.peak - d.ev.credit.oas >= 0.3) });
  const v = A.valuation?.ev || {};
  if (v.n20 != null && v.n20 < -3 && (v.n60 ?? 0) < -6) push({ level: 'warning', dir: -1, title: 'NAV deterioration is accelerating', what: `NAV ${pc(v.n20)} in 4 weeks, ${pc(v.n60)} in 3 months (payouts account for about 1.5% a month).`, why: 'Falling NAV erodes the asset base that earns the payout.', data: 'Yahoo XPDIX (PDI NAV)', confirmed: held((d) => (d.ev.valuation?.n20 ?? 0) < -3) });
  if (v.zAll != null && Math.abs(v.zAll) >= 2) push({ level: v.zAll < 0 ? 'info' : 'warning', dir: v.zAll < 0 ? 1 : -1, title: `PDI’s ${v.prem < 0 ? 'discount' : 'premium'} is unusual`, what: `${v.prem < 0 ? 'Discount' : 'Premium'} ${Math.abs(v.prem).toFixed(1)}%, ${Math.abs(v.zAll).toFixed(1)} standard deviations from its ~3-year average.`, why: v.zAll < 0 ? 'Deep discounts have often preceded better returns, unless the payout is cut.' : 'Rich premiums tend to shrink, which hurts the price even if NAV holds.', data: 'PDI price and NAV (Yahoo)', confirmed: held((d) => Math.abs(d.ev.valuation?.zAll ?? 0) >= 2) });
  const dist = A.distribution?.ev;
  if (dist && dist.coverage < 85) push({ level: 'warning', dir: -1, title: 'Distribution coverage is weak', what: `Verified coverage about ${dist.coverage.toFixed(0)}% (fiscal-year-to-date, ${longDate(FUND_FACTS.unii.asOf)}); FY2026 return of capital $${dist.roc.toFixed(2)} a share.`, why: 'Persistent shortfalls draw down NAV and raise the risk of a distribution cut.', data: 'PIMCO UNII report; N-CSR', confirmed: true });
  const lev = A.leverage?.ev;
  if (lev && (lev.L >= 0.4 || ((lev.vix ?? 0) > 30 && lev.L > 0.33) || lev.liquidityScore < 35)) push({ level: 'warning', dir: -1, title: 'Leverage risk is rising', what: `Leverage ${(lev.L * 100).toFixed(1)}%, liquidity score ${lev.liquidityScore}/100${lev.vix ? `, VIX ${lev.vix.toFixed(1)}` : ''}.`, why: 'In stressed markets, leveraged funds may have to sell assets at bad prices.', data: 'Leverage input; VIX; NFCI', confirmed: held((d) => (d.ev.leverage?.liquidityScore ?? 100) < 40) });
  const strongClusters = now.clusters.filter((c2) => c2.value >= 0.6).map((c2) => c2.cluster);
  if (strongClusters.length >= 3) push({ level: 'good', dir: 1, title: 'Several independent lines of evidence point to a reversal', what: `${strongClusters.length} independent evidence groups (${strongClusters.join(', ')}) show reversal evidence of 60%+.`, why: 'Agreement among independent agents is more trustworthy than any single signal.', data: 'Agent reports', confirmed: now.confirmation?.reversalConfirmed });
  const detCl = new Set(Object.values(A).filter((a) => a.direction < 0 && a.cluster).map((a) => a.cluster));
  if (detCl.size >= 3) push({ level: 'warning', dir: -1, title: 'Several independent agents detect deterioration', what: `${detCl.size} independent evidence groups are deteriorating: ${[...detCl].join(', ')}.`, why: 'Deterioration across unrelated data is harder to dismiss as noise.', data: 'Agent reports', confirmed: held((d) => Object.values(d.dirs).filter((x) => x < 0).length >= 4) });
  return out;
}

// Directional hit rate of each agent vs PDI's next ~3-month total return (in-sample, short window)
function accuracy(store, weekly) {
  const P = store.S.price, D = store.S.pdiDiv || [];
  if (!P) return [];
  const fwd = (t) => {
    const i = idxAt(P, t), j = idxAt(P, t + 91 * DAY);
    if (i < 0 || j < 0 || P[j].t < t + 80 * DAY) return null;
    const div = D.filter((x) => x.t > P[i].t && x.t <= P[j].t).reduce((s, x) => s + x.v, 0);
    return ((P[j].v + div) / P[i].v - 1) * 100;
  };
  const ids = Object.keys(weekly.at(-1)?.dirs || {});
  return ids.map((id) => {
    let hit = 0, n = 0, calls = 0;
    for (const w of weekly) {
      const d = w.dirs[id], r = fwd(w.t);
      if (r == null) continue;
      n++;
      if (!d) continue;
      calls++;
      if ((d > 0 && r > 0) || (d < 0 && r < 0)) hit++;
    }
    return { id, calls, n, hitRate: calls >= 8 ? hit / calls : null };
  });
}

// ---------------------------------------------------------------------------
// Upcoming events: confirmed (Fed calendar) vs estimated (usual timing)
// ---------------------------------------------------------------------------
export function upcomingEvents(tNow, n = 8) {
  const out = [];
  FOMC_2027.forEach(([d, decision]) => out.push({ date: d, name: decision ? 'FOMC rate decision' : 'FOMC meeting (strategy discussion, no decision)', status: 'confirmed', source: FOMC_SOURCE }));
  const start = new Date(tNow);
  for (let k = 0; k < 4; k++) {
    const y = start.getUTCFullYear(), m = start.getUTCMonth() + k + 1;
    const first = new Date(Date.UTC(y, m, 1));
    const holiday = (dt) => (dt.getUTCMonth() === 0 && dt.getUTCDate() === 1) || (dt.getUTCMonth() === 6 && dt.getUTCDate() === 4) || (dt.getUTCMonth() === 8 && dt.getUTCDay() === 1 && dt.getUTCDate() <= 7);
    let bd = new Date(first); while ([0, 6].includes(bd.getUTCDay()) || holiday(bd)) bd = new Date(bd.getTime() + DAY);
    out.push({ date: iso(bd.getTime()), name: 'PIMCO declares monthly distributions (usually first business day)', status: 'estimated' });
    let fri = new Date(first); while (fri.getUTCDay() !== 5 || holiday(fri)) fri = new Date(fri.getTime() + DAY);
    out.push({ date: iso(fri.getTime()), name: 'US jobs report (usually first Friday; check BLS)', status: 'estimated' });
    out.push({ date: iso(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 12)), name: 'CPI inflation report (mid-month; check BLS)', status: 'estimated' });
  }
  return out.filter((e) => new Date(e.date + 'T00:00:00Z').getTime() >= tNow - DAY).sort((a, b) => a.date.localeCompare(b.date)).slice(0, n);
}
