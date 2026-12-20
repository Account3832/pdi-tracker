// ---------------------------------------------------------------------------
// The specialist agents.
//
// Each agent looks at PDI from one perspective and runs its own investigation:
// a short chain of questions it answers from the data it is allowed to read.
// It does not see other agents' conclusions while it works (that happens later,
// in the challenge round). Every agent returns the same report shape:
//
//   score      0-100 health from this agent's perspective (null = not scored)
//   reversal   0-1 strength of evidence that conditions are turning better
//   direction  +1 improving, 0 stable/mixed, -1 deteriorating
//   headline   one-paragraph conclusion in plain English
//   steps      [{ q, a, sign }]   the investigation, question by question
//   findings   [{ text, sign, kind: fact|estimate|missing, key, asOf }]
//   ev         key numbers other agents may cite when challenging it
// ---------------------------------------------------------------------------
import { clamp, mean, std, bp, pc, ord, rsi, macd, sma, bollinger, longRunOasPct, longDate } from './lib.js';
import { FUND_FACTS, daysSince } from './facts.js';
import { DAY } from './store.js';

function builder() {
  const r = { steps: [], findings: [], missing: [], ev: {} };
  return {
    r,
    step(q, a, sign = 0) { r.steps.push({ q, a, sign }); },
    fact(text, sign = 0, key = null, asOf = null) { r.findings.push({ text, sign, kind: 'fact', key, asOf }); },
    est(text, sign = 0, key = null) { r.findings.push({ text, sign, kind: 'estimate', key }); },
    miss(text) { r.missing.push(text); r.findings.push({ text, sign: 0, kind: 'missing' }); },
    done(o) { return { ...r, ...o }; },
  };
}
const dirWord = (x, up, down, flat = 'roughly flat') => (x == null ? 'unknown' : x > 0 ? up : x < 0 ? down : flat);
const sgn = (x, th) => (x == null ? 0 : x > th ? 1 : x < -th ? -1 : 0);

// Aligned PDI premium/discount history from price and NAV rows
function premiumRows(v, n = 800) {
  const pr = v.rows('price', n), nv = v.rows('nav', n);
  const m = new Map(nv.map((x) => [x.d, x.v]));
  return pr.filter((x) => m.has(x.d)).map((x) => ({ d: x.d, t: x.t, v: (x.v / m.get(x.d) - 1) * 100 }));
}
function distsBetween(v, fromT) {
  return v.rows('pdiDiv', 400).filter((x) => x.t > fromT).reduce((s, x) => s + x.v, 0);
}

export const AGENTS = [
  // 1 ------------------------------------------------------------------------
  {
    id: 'credit', n: 1, name: 'Credit market regime', short: 'Credit regime',
    perspective: 'Reads the credit cycle as a whole: where spreads sit, why they are moving, and whether stress is spreading.',
    uses: ['oas', 'hyYield', 'ccc', 'bb', 'igOas', 'emOas', 'stlfsi', 'nfci', 'hyg', 'bkln'],
    group: 'credit', cluster: 'credit', reliability: 0.9,
    run(v) {
      const b = builder();
      const oas = v.at('oas'), dS = v.change('oas', 28), dY = v.change('hyYield', 28);
      if (!oas) return b.done({ score: null, reversal: null, direction: 0, headline: 'No junk-bond spread data available.' });
      const pct = longRunOasPct(oas.v);
      const dTsy = dY != null && dS != null ? dY - dS : null;
      // Q1 what is moving
      let why = 'Junk-bond yields are roughly unchanged over 4 weeks.';
      if (dY != null && Math.abs(dY) >= 0.1) {
        const sp = dS != null && Math.abs(dS) >= Math.abs(dTsy ?? 0);
        why = `Junk-bond yields ${dY > 0 ? 'rose' : 'fell'} ${bp(dY)} in 4 weeks, ${sp ? `mostly from credit spreads (${bp(dS)})` : `mostly from Treasury yields (${bp(dTsy)}), not credit fear`}.`;
      }
      b.step('Are junk bonds weakening, and is it credit spreads or Treasury yields?', why, -sgn(dS, 0.1));
      // Q2 quality concentration
      const dC = v.change('ccc', 28), dB = v.change('bb', 28);
      let conc = 'unknown';
      if (dC != null && dB != null) {
        if (dC > 0.25 && dC > 3 * Math.max(dB, 0.05)) conc = 'low-quality';
        else if (dB > 0.15 && dC > 0.15) conc = 'broad';
        else if (dC < -0.25 && dB <= 0.05) conc = 'healing-low';
        else conc = 'none';
      }
      const concText = {
        'low-quality': `Stress is concentrated in the lowest-rated borrowers: CCC spreads ${bp(dC)} vs BB ${bp(dB)}.`,
        broad: `Both CCC (${bp(dC)}) and BB (${bp(dB)}) spreads are widening, so weakness runs through the whole junk market.`,
        'healing-low': `The riskiest bonds are healing first: CCC ${bp(dC)} vs BB ${bp(dB)}.`,
        none: `No meaningful quality split: CCC ${bp(dC)}, BB ${bp(dB)}.`,
        unknown: 'Rating-bucket spreads unavailable.',
      }[conc];
      b.step('Is the move concentrated in lower-quality borrowers?', concText, conc === 'healing-low' ? 1 : conc === 'none' ? 0 : -1);
      // Q3 spreading?
      const dIG = v.change('igOas', 28), dEM = v.change('emOas', 28);
      const spreading = (dIG ?? 0) > 0.1 || (dEM ?? 0) > 0.25;
      b.step('Is it spreading beyond junk bonds?', dIG == null ? 'Investment-grade spread unavailable.' : `Spreads on safer company bonds (investment grade) moved ${bp(dIG)} and on emerging-market company bonds ${bp(dEM)} in 4 weeks: ${spreading ? 'the stress is spreading beyond junk bonds' : 'not spreading to safer or foreign borrowers'}.`, spreading ? -1 : 0);
      // Q4 loans vs bonds
      const bk = v.pctChange('bkln', 28), hy = v.pctChange('hyg', 28);
      if (bk != null && hy != null) b.step('Are company loans or junk bonds doing worse?', `A fund of company loans (BKLN) moved ${pc(bk)} vs a junk-bond fund (HYG) ${pc(hy)} over 4 weeks${bk < hy - 1 ? ': loans are lagging, a sign that borrowers with floating-rate debt are struggling' : ''}.`, sgn(bk - hy, 1));
      // Q5 system stress
      const st = v.at('stlfsi'), dSt = v.change('stlfsi', 28), nf = v.at('nfci');
      if (st) b.step('Do the Fed’s financial-stress gauges confirm it?', `The St. Louis Fed stress index, which measures strain across financial markets (0 = normal, above 0 = more stress than usual), is ${st.v.toFixed(2)}: ${st.v > 0.5 ? 'clearly stressed' : st.v > 0 ? 'slightly more stress than normal' : 'calmer than normal'}${dSt != null ? `, and ${dSt > 0.2 ? 'rising (getting more stressed)' : dSt < -0.2 ? 'falling (getting calmer)' : 'steady'} over the past month` : ''}.${nf ? ` The Chicago Fed conditions index, which measures how easy it is to borrow money (0 = normal, below 0 = easier than usual), is ${nf.v.toFixed(2)}: borrowing is ${nf.v > 0 ? 'harder' : 'easier'} than usual.` : ''}`, st.v > 0.5 || (dSt ?? 0) > 0.3 ? -1 : st.v < 0 ? 1 : 0);
      // regime
      const d90 = v.change('oas', 91);
      const pk = v.max('oas', 182);
      let phase;
      if (pct >= 0.65 && (dS ?? 0) > 0.1) phase = 'Stress: spreads wide and still widening';
      else if (pct >= 0.5 && pk && pk.v - oas.v >= 0.4) phase = 'Repair: spreads off their peak and narrowing';
      else if (pct < 0.4 && (d90 ?? 0) > 0.3) phase = 'Late cycle: spreads tight but starting to widen';
      else if (pct < 0.4) phase = 'Expansion: spreads tight and stable';
      else phase = 'Middle of the range: no clear phase';
      b.fact(`HY spread ${oas.v.toFixed(2)}%, about the ${ord(pct)} of its range since 1997 (estimated from published long-run figures).`, pct > 0.6 ? -1 : 0, 'oas', oas.d);
      b.est(`Cycle phase: ${phase}.`, phase.startsWith('Stress') || phase.startsWith('Late') ? -1 : phase.startsWith('Repair') ? 1 : 0);
      b.miss('Distress ratio and new-issue/refinancing volume (paid data)');
      let score = 50 + (0.5 - pct) * 40 - clamp((dS ?? 0) * 40, -20, 25) - clamp((st?.v ?? 0) * 8, -8, 20) - (spreading ? 8 : 0) - (conc === 'broad' ? 6 : 0);
      score = Math.round(clamp(score, 0, 100));
      let reversal = 0.1;
      if (pk && longRunOasPct(pk.v) >= 0.55 && pk.v - oas.v >= 0.3 && (dS ?? 0) < 0) reversal = 0.8;
      else if ((dS ?? 0) < -0.15) reversal = 0.45;
      else if ((dS ?? 0) > 0.15) reversal = 0;
      const direction = (dS ?? 0) > 0.12 || spreading ? -1 : (dS ?? 0) < -0.12 ? 1 : 0;
      const head = [
        dY != null && dY > 0.1 ? 'Junk bonds are weakening' : dY != null && dY < -0.1 ? 'Junk bonds are firming' : 'Junk bonds are steady',
        dY != null && Math.abs(dY) >= 0.1 ? (Math.abs(dS ?? 0) >= Math.abs(dTsy ?? 0) ? ', driven by wider credit spreads' : ', driven by Treasury yields rather than credit fear') : '',
        conc === 'low-quality' ? ', and the strain is concentrated in lower-quality (CCC) borrowers' : conc === 'broad' ? ', with weakness across rating buckets' : conc === 'healing-low' ? ', with the riskiest bonds recovering first' : '',
        '.',
        dIG != null ? (spreading ? ' Stress is showing up beyond junk bonds.' : ' Investment-grade credit is not confirming broader stress.') : '',
        ` Phase: ${phase.toLowerCase()}.`,
      ].join('');
      Object.assign(b.r.ev, { oas: oas.v, pct, dS, dY, dTsy, dC, dB, dIG, dEM, conc, spreading, stlfsi: st?.v, phase, peak: pk?.v });
      return b.done({ score, reversal, direction, headline: head });
    },
  },

  // 2 ------------------------------------------------------------------------
  {
    id: 'spreads', n: 2, name: 'Credit spread reversal', short: 'Spread reversal',
    perspective: 'Ignores the story and studies the shape of the spread line: speed, acceleration, volatility and exhaustion.',
    uses: ['oas', 'ccc', 'H:baa'],
    group: 'credit', cluster: 'credit', reliability: 0.85,
    run(v) {
      const b = builder();
      const oas = v.at('oas');
      if (!oas) return b.done({ score: null, reversal: null, direction: 0, headline: 'No spread data.' });
      const c20 = v.change('oas', 28), c60 = v.change('oas', 84), c90 = v.change('oas', 126);
      const c20prev = (() => { const a = v.ago('oas', 28), bb2 = v.ago('oas', 56); return a && bb2 ? a.v - bb2.v : null; })();
      const accel = c20 != null && c20prev != null ? c20 - c20prev : null;
      const p1 = v.pctile('oas', 365), p3 = v.pctile('oas', 365 * 3.2);
      const lr = longRunOasPct(oas.v);
      // 5-year percentile from the long-history Moody's Baa spread (ICE data on FRED only covers ~3 years)
      const baa = v.hRows('baa');
      let baa5 = null;
      if (baa.length > 200) {
        const cut = v.t - 5 * 365 * DAY; const w = baa.filter((x) => x.t > cut).map((x) => x.v);
        if (w.length > 100) baa5 = w.filter((x) => x <= baa.at(-1).v).length / w.length;
      }
      const w = v.window('oas', 400);
      const diffs = w.slice(1).map((x, i) => x - w[i]);
      const vol20 = std(diffs.slice(-20)), vol250 = std(diffs.slice(-250));
      const pk = v.max('oas', 126);
      const wks = pk ? (v.t - pk.t) / (7 * DAY) : null;
      b.step('How fast are spreads moving?', `20-day ${bp(c20)}, 60-day ${bp(c60)}, 90-day ${bp(c90)}.`, -sgn(c60, 0.15));
      b.step('Is the move speeding up or slowing down?', accel == null ? 'Not enough history.' : `The last 20 days moved ${bp(c20)} vs ${bp(c20prev)} the 20 days before: ${c20 > 0 ? (accel > 0.05 ? 'widening is accelerating' : accel < -0.05 ? 'widening is slowing (a first sign of exhaustion)' : 'widening at a steady pace') : accel < -0.05 ? 'tightening is accelerating' : accel > 0.05 ? 'tightening is losing steam' : 'tightening at a steady pace'}.`, c20 > 0 ? (accel < -0.05 ? 0 : -1) : 1);
      b.step('How unusual is today’s spread?', `Today’s spread is higher than ${p1 != null ? Math.round(p1 * 100) : 'n/a'}% of days in the past year, ${p3 != null ? Math.round(p3 * 100) : 'n/a'}% of days in ~3 years, and about ${Math.round(lr * 100)}% of days since 1997 (estimated)${baa5 != null ? `. A similar long-history measure (Moody’s Baa spread) is higher than ${Math.round(baa5 * 100)}% of the last 5 years` : ''}. ${lr < 0.4 ? 'So spreads are low by historical standards: lenders are relaxed.' : lr > 0.7 ? 'So spreads are high: lenders are scared, which has often been near bottoms.' : 'So spreads are around normal.'}`, lr > 0.7 ? 1 : 0);
      b.step('Is the spread jumping around more than usual?', vol20 && vol250 ? `Day-to-day moves in the spread are ${(vol20 / vol250).toFixed(2)}× their normal size over the past year${vol20 / vol250 > 1.5 ? ': an unstable, nervous market' : ': nothing unusual'}.` : 'n/a', vol20 && vol250 && vol20 / vol250 > 1.5 ? -1 : 0);
      let exhaustion = false;
      if (pk && longRunOasPct(pk.v) >= 0.75 && wks >= 2 && wks <= 8 && pk.v - oas.v >= 0.3) exhaustion = true;
      b.step('Is there an exhaustion pattern (stressed peak, then 2–8 weeks of narrowing)?', exhaustion ? `Yes: peak ${pk.v.toFixed(2)}% ${Math.round(wks)} weeks ago, now ${bp(oas.v - pk.v)} off it.` : pk && longRunOasPct(pk.v) < 0.75 ? 'No: the recent peak was not at stressed levels.' : 'No: the pattern is not complete.', exhaustion ? 1 : 0);
      b.fact(`HY OAS ${oas.v.toFixed(2)}% on ${oas.d}.`, 0, 'oas', oas.d);
      b.est('5-year ICE percentile unavailable: FRED keeps only 3 years of ICE data, so the Baa spread stands in.', 0);
      const score = Math.round(clamp(50 - (c60 ?? 0) * 35 - (c20 ?? 0) * 20 - (vol20 && vol250 ? Math.max(0, vol20 / vol250 - 1.2) * 15 : 0), 0, 100));
      const reversal = exhaustion ? 0.9 : c20 != null && c20 < -0.1 && (accel ?? 0) <= 0 ? 0.5 : c20 != null && c20 > 0 && (accel ?? 0) < -0.05 ? 0.3 : (c20 ?? 0) > 0.1 ? 0 : 0.15;
      const direction = sgn(-(c20 ?? 0) * 0.6 - (c60 ?? 0) * 0.4, 0.08);
      Object.assign(b.r.ev, { c20, c60, c90, accel, p1, p3, lr, baa5, exhaustion, volRatio: vol20 && vol250 ? vol20 / vol250 : null });
      return b.done({ score, reversal, direction, headline: `Spreads ${dirWord(c20 == null ? null : sgn(c20, 0.05), 'widened', 'narrowed')} ${bp(c20)} over 20 days and ${bp(c60)} over 60. ${accel != null ? (c20 > 0 && accel < -0.05 ? 'The widening is slowing, which often comes before a turn but is not one yet.' : c20 > 0 && accel > 0.05 ? 'The widening is accelerating.' : '') : ''} ${exhaustion ? 'A classic exhaustion pattern is in place.' : 'No exhaustion pattern.'}`.replace(/\s+/g, ' ').trim() });
    },
  },

  // 3 ------------------------------------------------------------------------
  {
    id: 'portfolio', n: 3, name: 'PDI portfolio analyst', short: 'Portfolio',
    perspective: 'Starts from what PDI actually owns, then asks how much of the fund sits where the market is hurting.',
    uses: ['oas', 'ccc', 'bb', 'bkln', 'hyg', 'emOas', 'usd', 'mortDq', 'homePx', 'creDq', 'cardDq', 'consDq', 'sloos', 'delinq', 'igOas'],
    group: 'portfolio', cluster: 'portfolio', reliability: 0.7,
    run(v) {
      const b = builder();
      const A = FUND_FACTS.allocation; const sl = A.slices;
      const age = daysSince(A.asOf, v.t);
      // Which market segments are under pressure (each from its own proxy)
      const seg = [];
      const add = (name, weight, sign, why) => seg.push({ name, weight, sign, why });
      const dC = v.change('ccc', 28), dB = v.change('bb', 28);
      add('Junk corporate bonds', sl.corporate + sl.preferred, -sgn((dB ?? 0) * 0.7 + (dC ?? 0) * 0.3, 0.12), `BB ${bp(dB)}, CCC ${bp(dC)} (4 wks)`);
      const bk = v.pctChange('bkln', 28), sloos = v.at('sloos'), sPrev = v.ago('sloos', 95, 140);
      add('Loans', sl.loans, sgn((bk ?? 0), 1) || (sloos && sPrev ? -sgn(sloos.v - sPrev.v, 5) : 0), `loan ETF ${pc(bk)}${sloos ? `; banks net ${sloos.v.toFixed(0)}% tightening` : ''}`);
      const hp = v.pctChange('homePx', 365), md = v.at('mortDq'), mdP = v.ago('mortDq', 95, 140);
      add('Non-agency mortgages', sl.nonAgencyMbs, (hp != null ? sgn(hp, 1) : 0) - (md && mdP ? sgn(md.v - mdP.v, 0.05) : 0), `home prices ${pc(hp)} y/y${md ? `, mortgage delinquencies ${md.v.toFixed(2)}%` : ''}`);
      const cd = v.at('cardDq'), cdP = v.ago('cardDq', 95, 140);
      add('Asset-backed (consumer)', sl.abs, cd && cdP ? -sgn(cd.v - cdP.v, 0.05) : 0, cd ? `card delinquencies ${cd.v.toFixed(2)}%${cdP ? ` (${bp(cd.v - cdP.v).replace(' bp', ' bp q/q')})` : ''}` : 'n/a');
      const dEM = v.change('emOas', 28);
      add('Emerging-market debt', sl.sovereign, -sgn(dEM, 0.2), `EM corporate spread ${bp(dEM)}`);
      const cr = v.at('creDq'), crP = v.ago('creDq', 95, 140);
      const tot = seg.reduce((s, x) => s + x.weight, 0);
      const hurt = seg.filter((x) => x.sign < 0), heal = seg.filter((x) => x.sign > 0);
      const hurtW = hurt.reduce((s, x) => s + x.weight, 0), healW = heal.reduce((s, x) => s + x.weight, 0);
      b.step('Where is the market under pressure right now?', hurt.length ? hurt.map((x) => `${x.name} (${x.why})`).join('; ') + '.' : 'No segment shows clear pressure.', hurt.length ? -1 : 0);
      b.step('How much of PDI sits in those segments?', `About ${hurtW.toFixed(0)}% of investments are in pressured segments and ${healW.toFixed(0)}% in improving ones (allocation as of ${longDate(A.asOf)}).`, sgn(healW - hurtW, 5));
      if (cr) b.step('Is commercial real estate (inside the mortgage and asset-backed buckets) a problem?', `CRE loan delinquencies ${cr.v.toFixed(2)}%${crP ? `, ${cr.v > crP.v + 0.05 ? 'rising' : cr.v < crP.v - 0.05 ? 'falling' : 'flat'} vs the prior quarter` : ''}.`, crP ? -sgn(cr.v - crP.v, 0.05) : 0);
      const topName = Object.entries(sl).sort((a, z) => z[1] - a[1])[0];
      b.fact(`Largest exposure: non-agency mortgages ${sl.nonAgencyMbs}% of investments; top three slices ${(sl.nonAgencyMbs + sl.loans + sl.corporate).toFixed(1)}%.`, 0, null, A.asOf);
      if (age > 200) b.est(`Holdings data is ${age} days old; the next semiannual report will update it.`, 0);
      FUND_FACTS.missing.slice(0, 1).forEach((m) => b.miss(m));
      const score = Math.round(clamp(50 + 45 * seg.reduce((s, x) => s + x.weight * clamp(x.sign, -1, 1), 0) / tot, 0, 100));
      const direction = sgn(healW - hurtW, 8);
      const reversal = clamp(healW / tot, 0, 1) * 0.9;
      const worst = hurt.sort((a, z) => z.weight - a.weight)[0];
      Object.assign(b.r.ev, { hurtW, healW, segments: seg, age, top: topName });
      return b.done({
        score, reversal, direction,
        headline: hurt.length
          ? `About ${hurtW.toFixed(0)}% of PDI’s holdings are in segments under pressure (largest: ${worst.name.toLowerCase()}, ${worst.weight.toFixed(1)}%), versus ${healW.toFixed(0)}% in segments that are improving, according to its latest available holdings (${longDate(A.asOf)}).`
          : `None of PDI’s main segments shows clear market pressure; ${healW.toFixed(0)}% of holdings sit in improving segments (holdings as of ${longDate(A.asOf)}).`,
      });
    },
  },

  // 4 ------------------------------------------------------------------------
  {
    id: 'rates', n: 4, name: 'Interest rate analyst', short: 'Rates',
    perspective: 'Separates inflation expectations from real rates and the Fed path, then traces each into PDI’s NAV and borrowing costs.',
    uses: ['ff', 'sofr', 'y2', 'y10', 'real10', 'be10', 'move'],
    group: 'rates', cluster: 'rates', reliability: 0.6,
    run(v, ctx) {
      const b = builder();
      const y2 = v.at('y2'), y10 = v.at('y10'), ff = v.at('ff');
      if (!y2 || !y10) return b.done({ score: null, reversal: null, direction: 0, headline: 'Treasury data unavailable.' });
      const d10 = v.change('y10', 28), d2 = v.change('y2', 28), dR = v.change('real10', 28), dBE = v.change('be10', 28);
      b.step('Why are long-term interest rates moving?', d10 == null ? 'n/a' : `The 10-year Treasury rate moved ${bp(d10)} in 4 weeks${dR != null && dBE != null ? `. Splitting that up: the part after inflation (real yield) moved ${bp(dR)} and expected inflation moved ${bp(dBE)}, so the move is ${Math.abs(dR) >= Math.abs(dBE) ? 'mostly about growth or Fed policy, not inflation' : 'mostly about inflation worries'}` : ''}.`, -sgn(d10, 0.1));
      const implied = ff ? y2.v - ff.v : null;
      b.step('What do markets expect the Fed to do?', implied == null ? 'n/a' : `The 2-year Treasury rate is ${bp(implied)} compared with the Fed’s current rate. When it is lower, markets expect rate cuts; higher means they expect rates to stay high or rise. Today markets expect ${implied < -0.25 ? 'rate cuts' : implied > 0.25 ? 'rates to stay high or rise' : 'little change'} over the next two years.`, implied == null ? 0 : implied < -0.25 ? 1 : implied > 0.25 ? -1 : 0);
      const curve = y10.v - y2.v, dCurve = d10 != null && d2 != null ? d10 - d2 : null;
      let kind = 'little change';
      if (dCurve != null && Math.abs(dCurve) > 0.08) kind = dCurve > 0 ? (d2 < 0 ? 'bull steepener (short rates falling: friendlier to leveraged funds)' : 'bear steepener (long rates rising: hurts bond values)') : (d2 > 0 ? 'bear flattener (short rates rising: costlier borrowing)' : 'bull flattener (long rates falling)');
      b.step('How is the gap between long and short rates changing?', `Long-term rates are ${bp(curve)} above short-term rates (the yield curve). Over 4 weeks: ${kind}.`, kind.startsWith('bull steep') ? 1 : kind.startsWith('bear') ? -1 : 0);
      const mv = v.at('move'), mvp = v.pctile('move', 365);
      b.step('Are interest rates swinging wildly?', mv ? `The MOVE index, which measures how much bond-market rates are jumping around, is ${mv.v.toFixed(0)}${mvp != null ? `, higher than ${Math.round(mvp * 100)}% of readings in the past year` : ''}${mvp != null && mvp > 0.8 ? ': unusually jumpy' : mvp != null && mvp < 0.3 ? ': unusually calm' : ''}.` : 'MOVE index unavailable.', mvp != null ? (mvp > 0.8 ? -1 : mvp < 0.3 ? 1 : 0) : 0);
      const lev = (ctx.leverage ?? 36) / 100, m = 1 / (1 - lev);
      const navEff = d10 != null ? -2.5 * d10 * m : null;
      const sofr = v.at('sofr'), dSofr = v.change('sofr', 91);
      b.step('What does this mean for PDI?', `With ~${(lev * 100).toFixed(0)}% leverage, the 4-week Treasury move implies about ${pc(navEff)} on NAV (assumes 2.5-year rate duration; PIMCO hedges much rate risk, so this may overstate it). ${sofr ? `Borrowing resets off SOFR (${sofr.v.toFixed(2)}%, ${bp(dSofr)} in 3 months).` : ''}`, -sgn(d10, 0.1) - sgn(dSofr, 0.15));
      if (y2) b.fact(`2Y ${y2.v.toFixed(2)}%, 10Y ${y10.v.toFixed(2)}%.`, 0, 'y10', y10.d);
      const score = Math.round(clamp(55 - (d10 ?? 0) * 30 - (d2 ?? 0) * 20 - (dSofr ?? 0) * 15 - (mvp != null ? (mvp - 0.5) * 20 : 0) + (implied != null && implied < -0.25 ? 6 : 0), 0, 100));
      const direction = sgn(-(d2 ?? 0) * 0.5 - (d10 ?? 0) * 0.5, 0.1);
      const reversal = (d2 ?? 0) < -0.1 && (mvp ?? 0.5) < 0.8 ? 0.6 : (d2 ?? 0) > 0.15 ? 0.05 : 0.25;
      Object.assign(b.r.ev, { d10, d2, dR, dBE, implied, curve, kind, move: mv?.v, movePct: mvp, dSofr, navEff });
      return b.done({ score, reversal, direction, headline: `Treasury yields ${dirWord(sgn(d10, 0.08), 'are rising', 'are falling', 'are steady')} (10Y ${bp(d10)}, 2Y ${bp(d2)} in 4 weeks)${dR != null ? `, ${Math.abs(dR ?? 0) >= Math.abs(dBE ?? 0) ? 'driven by real rates' : 'driven by inflation expectations'}` : ''}. Markets price ${implied != null && implied < -0.25 ? 'Fed cuts' : implied != null && implied > 0.25 ? 'tighter policy' : 'a steady Fed'}. ${(dSofr ?? 0) > 0.15 ? 'Borrowing costs are rising.' : (dSofr ?? 0) < -0.15 ? 'Borrowing costs are falling, which helps income.' : 'Borrowing costs are stable.'}` });
    },
  },

  // 5 ------------------------------------------------------------------------
  {
    id: 'mortgage', n: 5, name: 'Mortgage credit analyst', short: 'Mortgages',
    perspective: 'Focuses on housing and mortgage credit, PDI’s largest slice, where home prices and borrower health matter more than the Fed.',
    uses: ['mort30', 'y10', 'mbb', 'homePx', 'mortDq', 'creDq', 'move'],
    group: 'portfolio', cluster: 'mortgage', reliability: 0.55,
    run(v) {
      const b = builder();
      const m30 = v.at('mort30'), y10 = v.at('y10');
      const spread = m30 && y10 ? m30.v - y10.v : null;
      const spreadPrev = (() => { const a = v.ago('mort30', 91), c = v.ago('y10', 91); return a && c ? a.v - c.v : null; })();
      b.step('Are mortgage spreads widening?', spread == null ? 'n/a' : `30-yr mortgage rate is ${spread.toFixed(2)} pts over the 10Y (${spreadPrev != null ? bp(spread - spreadPrev) + ' vs 3 months ago' : ''}). Typical pre-2022 gap was about 1.7 pts.`, spreadPrev != null ? -sgn(spread - spreadPrev, 0.1) : 0);
      const hp = v.pctChange('homePx', 365), hp3 = v.pctChange('homePx', 91);
      b.step('Are home prices supporting borrowers?', hp == null ? 'n/a' : `Home prices ${pc(hp)} over a year (${pc(hp3)} over 3 months, not seasonally adjusted). Non-agency mortgage values depend on this because there is no government guarantee.`, sgn(hp, 1));
      const md = v.at('mortDq'), mdP = v.ago('mortDq', 95, 140);
      b.step('Are mortgage delinquencies rising?', md ? `${md.v.toFixed(2)}% of single-family mortgages delinquent${mdP ? `, ${md.v > mdP.v + 0.03 ? 'up' : md.v < mdP.v - 0.03 ? 'down' : 'flat'} vs prior quarter` : ''} (data published ~4.5 months after quarter start).` : 'n/a', md && mdP ? -sgn(md.v - mdP.v, 0.03) : 0);
      const mbb = v.pctChange('mbb', 63), mv = v.pctile('move', 365);
      b.step('How are mortgage bonds trading?', `Agency mortgage ETF ${pc(mbb)} over 3 months; rate volatility at the ${mv != null ? ord(mv) : 'n/a'} (mortgage bonds suffer when rates are volatile).`, sgn(mbb, 1) - (mv != null && mv > 0.8 ? 1 : 0));
      b.miss('Non-agency mortgage spreads and prepayment speeds (no free source)');
      const parts = [spreadPrev != null ? -sgn(spread - spreadPrev, 0.1) : 0, sgn(hp, 1), md && mdP ? -sgn(md.v - mdP.v, 0.03) : 0, sgn(mbb, 1)];
      const s = mean(parts);
      Object.assign(b.r.ev, { spread, hp, mortDq: md?.v, mbb });
      return b.done({ score: Math.round(clamp(50 + 30 * s, 0, 100)), reversal: clamp(0.2 + 0.5 * s, 0, 1), direction: sgn(s, 0.2), headline: `Housing credit looks ${s > 0.2 ? 'supportive' : s < -0.2 ? 'weaker' : 'mixed'}: home prices ${pc(hp)} y/y, mortgage delinquencies ${md ? md.v.toFixed(2) + '%' : 'n/a'}, mortgage spread ${spread != null ? spread.toFixed(2) + ' pts' : 'n/a'} over Treasuries.` });
    },
  },

  // 6 ------------------------------------------------------------------------
  {
    id: 'valuation', n: 6, name: 'NAV and valuation analyst', short: 'NAV & valuation',
    perspective: 'Compares what the market pays for PDI with what its holdings are worth, and asks which one is leading.',
    uses: ['price', 'nav', 'pdiDiv'],
    group: 'valuation', cluster: 'fund', reliability: 0.6,
    run(v) {
      const b = builder();
      const p = v.at('price', 6), n = v.at('nav', 6);
      if (!p || !n) return b.done({ score: null, reversal: null, direction: 0, headline: 'Price or NAV unavailable.' });
      const prem = (p.v / n.v - 1) * 100;
      const pr = premiumRows(v, 800).map((x) => x.v);
      const y1 = pr.slice(-252), all = pr;
      const z1 = y1.length > 100 ? (prem - mean(y1)) / (std(y1) || 1) : null;
      const zAll = all.length > 300 ? (prem - mean(all)) / (std(all) || 1) : null;
      b.step('Is PDI cheap or expensive versus its own history?', `The share price is ${Math.abs(prem).toFixed(2)}% ${prem >= 0 ? 'above (a premium to)' : 'below (a discount to)'} the value of what PDI owns. Over the last ~3 years the average was ${pc(mean(all), 1)}. Today’s level is ${zAll != null ? `${Math.abs(zAll).toFixed(1)} standard deviations ${zAll < 0 ? 'cheaper' : 'more expensive'} than normal (beyond 2 is rare)` : 'n/a'}.`, zAll != null ? -sgn(zAll, 1) : 0);
      const n20 = v.pctChange('nav', 28), n60 = v.pctChange('nav', 91), p20 = v.pctChange('price', 28);
      b.step('Is the NAV (the holdings) holding up?', `NAV ${pc(n20)} over 4 weeks, ${pc(n60)} over 3 months (NAV drops by each payout on ex-date, about 1.5% a month).`, sgn((n60 ?? 0) + 4.5, 1.5));
      const gap = p20 != null && n20 != null ? p20 - n20 : null;
      b.step('Is the market price leading or lagging the NAV?', gap == null ? 'n/a' : Math.abs(gap) < 1.5 ? 'Price and NAV are moving together.' : gap < 0 ? `Price is falling faster than NAV (${pc(p20)} vs ${pc(n20)}): selling pressure or worry about the payout, not (yet) the holdings.` : `Price is rising faster than NAV (${pc(p20)} vs ${pc(n20)}): buyers returning ahead of the holdings.`, gap == null ? 0 : sgn(gap, 1.5));
      const pv = v.rows('price', 260).map((x) => x.v);
      const ma20 = sma(pv, 20), ma50 = sma(pv, 50), ma200 = sma(pv, 200);
      b.step('What do price trends say?', `Price $${p.v.toFixed(2)} vs its average over the last 20 trading days $${ma20?.toFixed(2) ?? 'n/a'}, 50 days $${ma50?.toFixed(2) ?? 'n/a'} and 200 days $${ma200?.toFixed(2) ?? 'n/a'}. ${ma200 ? (p.v < ma200 ? 'Below the long-term average: still a downtrend.' : 'Above the long-term average: an uptrend.') : ''}`, ma200 ? sgn(p.v - ma200, 0.01 * ma200) : 0);
      const tr = (days) => { const a = v.ago('price', days, 8); return a ? ((p.v + distsBetween(v, a.t)) / a.v - 1) * 100 : null; };
      const trn = (days) => { const a = v.ago('nav', days, 8); return a ? ((n.v + distsBetween(v, a.t)) / a.v - 1) * 100 : null; };
      const t1 = tr(30), t3 = tr(91), t12 = tr(365), tn12 = trn(365);
      b.fact(`Total return with distributions: 1 month ${pc(t1)}, 3 months ${pc(t3)}, 1 year ${pc(t12)} (NAV 1 year ${pc(tn12)}).`, sgn(t12, 0), 'price', p.d);
      const score = Math.round(clamp(50 - (zAll ?? 0) * 10 + clamp((n60 ?? -4.5) + 4.5, -10, 10) * 2 + (ma200 ? clamp((p.v / ma200 - 1) * 200, -15, 15) : 0), 0, 100));
      const direction = sgn(((n60 ?? -4.5) + 4.5) + (gap ?? 0) * 0.5, 1.2);
      const reversal = (zAll ?? 0) < -1 && (gap ?? 0) > 1 ? 0.75 : (zAll ?? 0) < -1 ? 0.35 : (gap ?? 0) > 1.5 ? 0.4 : 0.15;
      Object.assign(b.r.ev, { prem, z1, zAll, n20, n60, p20, gap, ma200, belowMa200: ma200 ? p.v < ma200 : null, t12, tn12, avgPrem: mean(all) });
      return b.done({ score, reversal, direction, headline: `PDI trades at a ${prem >= 0 ? 'premium' : 'discount'} of ${Math.abs(prem).toFixed(1)}% (${zAll != null ? (zAll < -1 ? 'cheap' : zAll > 1 ? 'expensive' : 'normal') + ' vs its ~3-year history' : 'history unavailable'}). ${gap != null && Math.abs(gap) >= 1.5 ? (gap < 0 ? 'The price is falling faster than the holdings, so investor sentiment is doing the damage.' : 'The price is recovering faster than the holdings.') : 'Price and NAV are moving together.'} 1-year total return ${pc(t12)} on price, ${pc(tn12)} on NAV.` });
    },
  },

  // 7 ------------------------------------------------------------------------
  {
    id: 'distribution', n: 7, name: 'Distribution sustainability analyst', short: 'Distribution',
    perspective: 'Assumes nothing about the payout: only verified income figures count, and every gap is named.',
    uses: ['pdiDiv', 'nav', 'price', 'sofr'],
    group: 'distribution', cluster: 'fund', reliability: 0.75,
    run(v, ctx) {
      const b = builder();
      const F = FUND_FACTS.fiscalYear, U = FUND_FACTS.unii;
      // No look-ahead: before these figures were published, the agent has no verified number
      if (v.t < new Date(F.publishedBy + 'T00:00:00Z').getTime()) {
        b.miss('No verified income figures loaded for this date');
        return b.done({ score: null, reversal: null, direction: 0, headline: 'No verified payout-coverage figures were published as of this date, so the agent makes no call.' });
      }
      const uOk = v.t >= new Date(U.publishedBy + 'T00:00:00Z').getTime();
      const divs = v.rows('pdiDiv', 60);
      const last = divs.at(-1);
      // Regular payouts only: drop specials (well above the typical amount) and rounding noise in the feed
      const med = divs.length ? [...divs].map((x) => x.v).sort((a, z) => a - z)[Math.floor(divs.length / 2)] : null;
      const regular = divs.filter((x) => x.v <= med * 1.5);
      const specials = divs.filter((x) => x.v > med * 1.5);
      let changed = null;
      for (let i = regular.length - 1; i > 0; i--) if (Math.abs(regular[i].v - regular[i - 1].v) > 0.002) { changed = { from: regular[i - 1].v, to: regular[i].v, d: regular[i].d }; break; }
      const declared = ctx.state?.monthlyDist;
      const shown = last && declared && Math.abs(last.v - declared) < 0.002 ? declared : last?.v;
      b.step('Has the payout changed?', last ? `Last regular payout $${shown.toFixed(4)} (ex-date ${longDate(last.d)}). ${changed ? `Last change: $${changed.from.toFixed(4)} → $${changed.to.toFixed(4)} on ${longDate(changed.d)}.` : `No change across the last ${regular.length} regular payouts.`}${specials.length ? ` Plus ${specials.length} special distribution${specials.length > 1 ? 's' : ''} (latest ${longDate(specials.at(-1).d)}), not counted as a change.` : ''}` : 'Distribution history unavailable.', changed && changed.to < changed.from ? -1 : 0);
      const fyCov = (F.nii / F.totalDist) * 100;
      b.step('Is the payout earned? (verified annual figures)', `Fiscal year to June 30, 2026: net investment income $${F.nii.toFixed(2)} vs $${F.totalDist.toFixed(2)} paid = ${fyCov.toFixed(1)}% covered (prior year ${((F.niiPrior / F.totalDist) * 100).toFixed(1)}%). $${F.roc.toFixed(2)} a share (${((F.roc / F.totalDist) * 100).toFixed(0)}%) was tax-basis return of capital, up from $${F.rocPrior.toFixed(2)}.`, fyCov < 90 ? -1 : 0);
      const uAge = daysSince(U.asOf, v.t);
      if (uOk) b.step('What do the latest monthly figures say?', `PIMCO’s UNII report for ${U.asOf}: ${U.coverageFytd}% fiscal-year-to-date coverage, ${U.coverage3m}% over 3 months, undistributed income ${U.uniiPerShare < 0 ? '−' : ''}$${Math.abs(U.uniiPerShare).toFixed(2)} a share${U.secondary ? ' (read from a secondary report of PIMCO’s figures)' : ''}. ${uAge > 45 ? `This is ${uAge} days old; newer reports likely exist.` : ''}`, U.coverageFytd < 90 ? -1 : 0);
      const userCov = ctx.state?.coverage;
      if (userCov != null && Math.abs(userCov - U.coverageFytd) > 2) b.est(`Your Inputs say coverage is ${userCov}%, which differs from the last verified ${U.coverageFytd}%. The agent uses the verified figure.`, 0);
      // Borrowing cost
      const sofr = v.at('sofr'), nav = v.at('nav', 8);
      const lev = (ctx.leverage ?? FUND_FACTS.leverage.value) / 100;
      const perShare100 = nav ? (lev / (1 - lev)) * nav.v * 0.01 : null;
      b.step('How exposed is income to borrowing costs?', `Interest on borrowings was $${F.interestExpense.toFixed(0)}M, ${((F.interestExpense / F.totalIncome) * 100).toFixed(0)}% of total income, at an average ${F.repoCost}% rate. ${perShare100 ? `Each +1 pt on borrowing rates costs about $${perShare100.toFixed(3)} a share a year, ${((perShare100 / F.totalDist) * 100).toFixed(1)} pts of coverage.` : ''} ${sofr ? `SOFR is ${sofr.v.toFixed(2)}%, ${sofr.v + (ctx.state?.repoSpread ?? 0.4) < F.repoCost ? 'below' : 'above'} last year’s average borrowing cost, which ${sofr.v + (ctx.state?.repoSpread ?? 0.4) < F.repoCost ? 'helps' : 'hurts'} income.` : ''}`, sofr ? sgn(F.repoCost - sofr.v - (ctx.state?.repoSpread ?? 0.4), 0.15) : 0);
      const navChg = ((F.navEnd - F.navStart) / F.navStart) * 100;
      b.fact(`NAV fell ${pc(navChg)} over the fiscal year while paying $${F.totalDist.toFixed(2)}: part of the payout came out of capital.`, navChg < 0 ? -1 : 0, null, F.asOf);
      b.miss('Monthly Section 19(a) return-of-capital estimates (not collected)');
      const cov = uOk ? U.coverageFytd : fyCov;
      const score = Math.round(clamp(cov < 65 ? 10 : cov < 75 ? 10 + (cov - 65) * 1.5 : cov < 95 ? 25 + (cov - 75) * 1.75 : 60 + (cov - 95) * 3, 0, 100));
      const direction = uOk && U.coverage3m > U.coverageFytd + 2 ? 1 : uOk && U.coverage3m < U.coverageFytd - 2 ? -1 : fyCov < (F.niiPrior / F.totalDist) * 100 ? -1 : 0;
      Object.assign(b.r.ev, { coverage: cov, fyCov, roc: F.roc, uAge, cutRisk: cov < 85, perShare100, changed });
      return b.done({
        score, reversal: direction > 0 ? 0.5 : 0.1, direction,
        headline: `The payout is not fully earned: verified coverage is about ${cov.toFixed(0)}% (${uOk ? `fiscal-year-to-date, ${longDate(U.asOf)}` : `fiscal year to ${longDate(F.asOf)}`}) and ${((F.roc / F.totalDist) * 100).toFixed(0)}% of last year’s distributions were return of capital. PIMCO has not cut the regular payout${changed ? ` since ${longDate(changed.d)}` : ' in the available history'}, but a shortfall this size, if it persists, raises the risk of a cut. Not confirmed: no newer verified figure is loaded.`,
      });
    },
  },

  // 8 ------------------------------------------------------------------------
  {
    id: 'leverage', n: 8, name: 'Leverage and funding risk analyst', short: 'Leverage & funding',
    perspective: 'Thinks like the fund’s lender: how much borrowing, at what cost, and how much a shock would be amplified.',
    uses: ['sofr', 'hyYield', 'nfci', 'vix', 'vix3m', 'hygVol', 'hyg', 'nav'],
    group: 'rates', cluster: 'rates', reliability: 0.6,
    run(v, ctx) {
      const b = builder();
      const L = (ctx.leverage ?? FUND_FACTS.leverage.value) / 100, m = 1 / (1 - L);
      b.step('How much does borrowing magnify gains and losses?', `About ${(L * 100).toFixed(1)}% of what PDI owns is bought with borrowed money, so every 1% move in its holdings moves NAV about ${m.toFixed(2)}%. PDI owns roughly $${(1 / L).toFixed(2)} of assets for every $1 it has borrowed (estimate).`, L > 0.4 ? -1 : 0);
      const sofr = v.at('sofr'), hy = v.at('hyYield');
      const cost = sofr ? sofr.v + (ctx.state?.repoSpread ?? 0.4) : null;
      const carry = cost != null && hy ? hy.v - cost : null;
      b.step('Is borrowing still profitable?', carry == null ? 'n/a' : `PDI borrows at roughly ${cost.toFixed(2)}% (the SOFR overnight rate plus an assumed ${(ctx.state?.repoSpread ?? 0.4).toFixed(2)}) and junk bonds pay ${hy.v.toFixed(2)}%, so it earns about ${carry.toFixed(2)} percentage points on borrowed money. Last fiscal year it paid ${FUND_FACTS.fiscalYear.repoCost}% on average to borrow.`, carry == null ? 0 : carry > 3 ? 1 : carry < 1.5 ? -1 : 0);
      // Liquidity
      const vx = v.at('vix'), v3 = v.at('vix3m'), nf = v.at('nfci');
      const term = vx && v3 ? vx.v / v3.v : null;
      const vr = (() => { const a = v.mean('hygVol', 7), c = v.mean('hygVol', 100); return a && c ? a / c : null; })();
      let liq = 0;
      if (term != null) liq += term > 1 ? -1 : term < 0.9 ? 0.5 : 0;
      if (nf) liq += nf.v > 0 ? -1 : 0.5;
      if (vr != null) liq += vr > 1.6 ? -1 : 0;
      b.step('Can PDI keep borrowing and can investors trade easily?', `${term != null ? `Fear right now vs. fear about the next 3 months (VIX ÷ VIX3M) is ${term.toFixed(2)}: ${term > 1 ? 'above 1, so investors are more scared about now than later, a sign of panic' : 'below 1, which is normal (no immediate panic)'}` : 'Fear gauges unavailable'}. ${nf ? `Borrowing conditions (Chicago Fed index, 0 = normal) are ${nf.v.toFixed(2)}: money is ${nf.v > 0 ? 'harder' : 'easier'} to borrow than usual.` : ''} ${vr != null ? `Trading in the main junk-bond fund is ${vr.toFixed(2)}× its normal volume${vr > 1.6 ? ', a sign of heavy selling' : ''}.` : ''}`, sgn(liq, 0.4));
      const shock = (x) => L / (L + (1 - L) * (1 - x));
      b.step('What if NAV drops?', `A 10% NAV drop would lift leverage to about ${(shock(0.1) * 100).toFixed(1)}%, 15% to ${(shock(0.15) * 100).toFixed(1)}%. Funds often sell assets to bring leverage back down, which can lock in losses.`, 0);
      const navD = v.pctChange('nav', 28);
      const liquidityScore = Math.round(clamp(50 + liq * 18, 0, 100));
      const score = Math.round(clamp(60 - (L - 0.33) * 150 + (carry != null ? clamp((carry - 2.5) * 8, -20, 15) : 0) + liq * 6, 0, 100));
      Object.assign(b.r.ev, { L, m, cost, carry, term, nfci: nf?.v, volRatio: vr, liquidityScore, navD, vix: vx?.v });
      return b.done({ score, reversal: liq > 0.4 ? 0.55 : liq < -0.5 ? 0.05 : 0.25, direction: sgn(liq + (carry != null ? (carry > 3 ? 0.5 : carry < 1.5 ? -0.5 : 0) : 0), 0.4), headline: `Leverage of ${(L * 100).toFixed(1)}% means NAV moves about ${m.toFixed(2)}× the holdings, so ${liq < -0.5 ? 'with liquidity tightening, leverage could amplify damage meaningfully' : 'leverage amplifies any move but funding markets look orderly'}. Borrowing ${carry != null && carry > 2 ? `still earns a healthy carry (${carry.toFixed(1)} pts)` : carry != null ? `earns a thin carry (${carry.toFixed(1)} pts)` : 'carry unknown'}.` });
    },
  },

  // 9 ------------------------------------------------------------------------
  {
    id: 'technical', n: 9, name: 'Technical reversal analyst', short: 'Technicals',
    perspective: 'Reads only price, volume and momentum, on the view that the tape shows turns before the fundamentals do. Lowest reliability by design.',
    uses: ['price', 'pdiVol', 'hyg', 'b_JNK', 'pdiDiv'],
    group: 'momentum', cluster: 'technical', reliability: 0.35,
    run(v) {
      const b = builder();
      const rows = v.rows('price', 300); const c = rows.map((x) => x.v);
      if (c.length < 60) return b.done({ score: null, reversal: null, direction: 0, headline: 'Not enough price history.' });
      const r = rsi(c), M = macd(c), last = c.at(-1);
      const ma = { 20: sma(c, 20), 50: sma(c, 50), 100: sma(c, 100), 200: sma(c, 200) };
      const above = Object.entries(ma).filter(([, x]) => x && last > x).map(([k]) => k);
      b.step('Where is price versus its moving averages?', `Above ${above.length ? above.join(', ') + '-day' : 'none'} of the 20/50/100/200-day averages.`, above.length >= 3 ? 1 : above.length <= 1 ? -1 : 0);
      const R = r.at(-1); const bb = bollinger(c);
      b.step('Has the price fallen too far, too fast, or is it turning?', `RSI (0–100 gauge of recent price speed; under 30 = fallen fast, over 70 = risen fast) is ${R?.toFixed(0)}${R < 30 ? ': oversold' : R > 70 ? ': overbought' : ': neither extreme'}. MACD (trend-speed gauge) is ${M.hist.at(-1) > M.hist.at(-4) ? 'improving' : 'weakening'}. Price sits ${(bb.pctB * 100).toFixed(0)}% of the way up its normal recent range (Bollinger band; 0% = bottom, 100% = top).`, M.hist.at(-1) > M.hist.at(-4) ? 1 : -1);
      // divergence: lower low in price, higher low in RSI
      const i = c.length - 1;
      let j2 = i, j1 = i - 11;
      for (let k = i - 9; k <= i; k++) if (c[k] < c[j2]) j2 = k;
      for (let k = i - 40; k <= i - 11; k++) if (c[k] < c[j1]) j1 = k;
      const div = c[j2] < c[j1] && r[j2] != null && r[j1] != null && r[j2] > r[j1] + 2;
      b.step('Any bullish divergence?', div ? 'Yes: price made a lower low but RSI made a higher low.' : 'No.', div ? 1 : 0);
      const vol = v.window('pdiVol', 160);
      const vr = vol.length > 100 ? mean(vol.slice(-20)) / mean(vol.slice(-100)) : null;
      b.step('How busy is trading?', vr == null ? 'Volume unavailable.' : `Shares traded over the last 20 days are ${vr.toFixed(2)}× the usual amount${vr > 1.4 && last < ma[20] ? ': heavy selling' : vr > 1.4 ? ': heavy buying' : ': normal activity'}.`, vr != null && vr > 1.4 ? (last < ma[20] ? -1 : 1) : 0);
      const trP = (() => { const a = v.ago('price', 91, 8); return a ? ((last + distsBetween(v, a.t)) / a.v - 1) * 100 : null; })();
      const hy3 = v.pctChange('hyg', 91), jn3 = v.pctChange('b_JNK', 91);
      b.step('Is PDI beating or lagging junk-bond ETFs?', `3-month PDI total return ${pc(trP)} vs HYG ${pc(hy3)}, JNK ${pc(jn3)} (ETF figures are price only, so they understate the ETFs by about 1.5 pts).`, trP != null && hy3 != null ? sgn(trP - hy3 - 1.5, 2) : 0);
      b.est('Technical signals have weak evidence as predictors on their own; they are given the least weight.', 0);
      const pts = b.r.steps.map((s) => s.sign);
      const s = mean(pts);
      Object.assign(b.r.ev, { rsi: R, above, div, volRatio: vr, belowMa200: ma[200] ? last < ma[200] : null, rel: trP != null && hy3 != null ? trP - hy3 - 1.5 : null, macdUp: M.hist.at(-1) > M.hist.at(-4) });
      return b.done({ score: Math.round(clamp(50 + 40 * s, 0, 100)), reversal: clamp(0.25 + 0.5 * s + (div ? 0.2 : 0), 0, 1), direction: sgn(s, 0.2), headline: `The chart is ${s > 0.2 ? 'improving' : s < -0.2 ? 'weak' : 'mixed'}: price above ${above.length} of 4 moving averages, RSI ${R?.toFixed(0)}, momentum ${M.hist.at(-1) > M.hist.at(-4) ? 'turning up' : 'fading'}${div ? ', with a bullish divergence' : ''}.` });
    },
  },

  // 10 -----------------------------------------------------------------------
  {
    id: 'macro', n: 10, name: 'Macro and news intelligence', short: 'Macro & news',
    perspective: 'Looks for the economic cause behind market moves (jobs, inflation, banks, the Fed) and reports only confirmed facts.',
    uses: ['unrate', 'sahm', 'claims', 'cpi', 'banks', 'spx'],
    group: null, cluster: 'macro', reliability: 0.5,
    run(v, ctx) {
      const b = builder();
      const sahm = v.at('sahm'), u = v.at('unrate'), du = v.change('unrate', 95);
      b.step('Is a recession warning flashing?', sahm ? `The Sahm rule, a recession warning based on how fast unemployment is rising, reads ${sahm.v.toFixed(2)}. Readings of 0.50 or more have marked the start of past recessions, so ${sahm.v >= 0.5 ? 'it is flashing' : 'it is not flashing'}. Unemployment is ${u ? u.v.toFixed(1) + '%' : 'n/a'}${du != null ? ` (${du >= 0 ? 'up' : 'down'} ${Math.abs(du).toFixed(1)} points over 3 months)` : ''}.` : 'n/a', sahm ? (sahm.v >= 0.5 ? -1 : sahm.v < 0.2 ? 1 : 0) : 0);
      const c4 = v.mean('claims', 28), c26 = v.mean('claims', 182);
      b.step('Are layoffs picking up?', c4 && c26 ? `About ${Math.round(c4 / 1000)},000 people a week filed new unemployment claims over the last 4 weeks, vs ${Math.round(c26 / 1000)},000 a week over 6 months (${pc((c4 / c26 - 1) * 100)}).` : 'n/a', c4 && c26 ? -sgn(c4 / c26 - 1, 0.08) : 0);
      const cpiY = v.pctChange('cpi', 365), cpi3 = (() => { const a = v.at('cpi'), z = v.ago('cpi', 91, 60); return a && z ? ((a.v / z.v) ** 4 - 1) * 100 : null; })();
      b.step('Is inflation stopping the Fed from cutting rates?', cpiY != null ? `Consumer prices (CPI) rose ${pc(cpiY)} over the past year, and at a ${pc(cpi3)} yearly pace over the last 3 months. The Fed aims for about 2%.` : 'n/a', cpi3 != null ? (cpi3 > 3.5 ? -1 : cpi3 < 2.5 ? 1 : 0) : 0);
      const bk = v.at('banks'), bk200 = v.mean('banks', 290), dBk = v.pctChange('banks', 28);
      b.step('Are banks under stress?', bk && bk200 ? `Big US bank shares (KBW bank index) are ${bk.v > bk200 ? 'above' : 'below'} their average price of the past 200 trading days and ${pc(dBk)} over 4 weeks${bk.v < bk200 && (dBk ?? 0) < -5 ? ': a warning sign' : ''}.` : 'Bank index n/a.', bk && bk200 ? (bk.v < bk200 && (dBk ?? 0) < -5 ? -1 : bk.v > bk200 ? 1 : 0) : 0);
      const news = (ctx.news || []).filter((x) => x.date && (v.t - new Date(x.date + 'T00:00:00Z').getTime()) / DAY <= 45 && (x.source !== 'Federal Reserve' || /monetary|FOMC|discount rate|bank|stress|financial/i.test(x.category + ' ' + x.title)));
      b.step('Any confirmed news with a link to PDI?', news.length ? news.slice(0, 5).map((x) => `${x.date}: ${x.title} (${x.source})`).join('; ') : 'No Fed policy releases or PDI SEC filings in the last 45 days in the feed.', 0);
      b.miss('Corporate earnings and rating-agency downgrade data (not free)');
      const s = mean(b.r.steps.map((x) => x.sign));
      Object.assign(b.r.ev, { sahm: sahm?.v, claimsRatio: c4 && c26 ? c4 / c26 : null, cpi3, banksWeak: bk && bk200 ? bk.v < bk200 : null, news });
      return b.done({ score: Math.round(clamp(50 + 35 * s, 0, 100)), reversal: clamp(0.25 + 0.45 * s, 0, 1), direction: sgn(s, 0.2), headline: `The economy looks ${s > 0.2 ? 'supportive' : s < -0.2 ? 'weaker' : 'mixed'} for credit: Sahm indicator ${sahm ? sahm.v.toFixed(2) : 'n/a'}, jobless claims ${c4 && c26 ? (c4 > c26 * 1.08 ? 'rising' : c4 < c26 * 0.95 ? 'falling' : 'steady') : 'n/a'}, inflation ${cpi3 != null ? (cpi3 > 3.5 ? 'running hot' : cpi3 < 2.5 ? 'cooling' : 'near target-ish') : 'n/a'}.` });
    },
  },

  // 11 -----------------------------------------------------------------------
  {
    id: 'stress', n: 11, name: 'Stress testing', short: 'Stress tests',
    perspective: 'Assumes the bad case happens and measures the damage. Scenarios, not forecasts.',
    uses: ['nav', 'price', 'sofr'],
    group: null, cluster: null, reliability: 0,
    run(v, ctx) {
      const b = builder();
      const n = v.at('nav', 8), p = v.at('price', 8);
      if (!n || !p) return b.done({ score: null, reversal: null, direction: 0, headline: 'NAV unavailable.', scenarios: [] });
      const L = (ctx.leverage ?? FUND_FACTS.leverage.value) / 100, m = 1 / (1 - L);
      const SD = 3.5, RD = 2.5; // spread and rate duration of the holdings (assumptions)
      const annualDist = (ctx.state?.monthlyDist ?? 0.2205) * 12;
      const cov0 = FUND_FACTS.unii.coverageFytd;
      const nii0 = (cov0 / 100) * annualDist;
      const borrowed = n.v * (m - 1);
      const prem = (p.v / n.v - 1) * 100;
      const scen = (name, navPct, dNii, note, discWiden = 0) => {
        const nav1 = n.v * (1 + navPct / 100);
        const L1 = borrowed / (borrowed + nav1);
        const price1 = nav1 * (1 + (prem - discWiden) / 100);
        return { name, navPct, nav: nav1, price: price1, pricePct: (price1 / p.v - 1) * 100, lev: L1 * 100, cov: ((nii0 + dNii) / annualDist) * 100, note };
      };
      const fund1 = -borrowed * 0.01;
      const credit = 0.82; // share of investments with meaningful credit risk (allocation less cash, common, other)
      const scenarios = [
        scen('Spreads +100 bp', -SD * 1 * m, 0, 'Spread duration 3.5 yrs (assumed); discount widens 3 pts per 100 bp', 3),
        scen('Spreads +200 bp', -SD * 2 * m, 0, 'Same assumptions, linear (real losses can be larger)', 6),
        scen('Spreads +300 bp', -SD * 3 * m, 0, 'Roughly a 2020-style shock', 9),
        scen('Treasuries +100 bp', -RD * 1 * m, fund1, 'Rate duration 2.5 yrs (assumed); borrowing costs also rise 1 pt'),
        scen('Treasuries −100 bp', RD * 1 * m, -fund1, 'Borrowing costs fall 1 pt'),
        scen('Financing +100 bp', 0, fund1, 'Lenders charge 1 pt more over SOFR; no market move'),
        scen('Defaults +4 pts', -(0.04 * 0.6 * credit) * 100 * m, -0.04 * credit * nii0, '4% more of credit holdings default, 40% recovery (assumed)'),
        scen('NAV −5%', -5, 0, 'Shock from any source'),
        scen('NAV −10%', -10, 0, 'Shock from any source'),
        scen('NAV −15%', -15, 0, 'Shock from any source'),
      ];
      scenarios.forEach((s) => b.est(`${s.name}: NAV ${pc(s.navPct)} → $${s.nav.toFixed(2)}, leverage ${s.lev.toFixed(1)}%, coverage ${s.cov.toFixed(0)}%.`, s.navPct < -10 ? -1 : 0));
      const worst = scenarios[2];
      b.step('How bad could a large credit shock be?', `A +300 bp spread shock would cut NAV by roughly ${Math.abs(worst.navPct).toFixed(0)}% and push leverage to ${worst.lev.toFixed(0)}% (linear estimate from assumed durations).`, -1);
      b.step('How sensitive is the payout to funding?', `+1 pt on borrowing costs cuts coverage by about ${Math.abs(scenarios[5].cov - cov0).toFixed(1)} pts, to ${scenarios[5].cov.toFixed(0)}%.`, 0);
      Object.assign(b.r.ev, { worstNav: worst.navPct });
      return b.done({ score: null, reversal: null, direction: 0, scenarios, headline: `Scenarios, not forecasts: a 200 bp spread shock would cut NAV by about ${Math.abs(scenarios[1].navPct).toFixed(0)}% because leverage magnifies the ${(SD * 2).toFixed(0)}% hit to the holdings; a 1 pt rise in funding costs would trim coverage to about ${scenarios[5].cov.toFixed(0)}%.` });
    },
  },
];
