import { describe, it, expect } from 'vitest';
import { makeData, makeHistory } from './fixture.js';
import { makeStore, view, idxAt, DAY, T } from '../src/agents/store.js';
import { rsi, sma, bollinger, longRunOasPct, std } from '../src/agents/lib.js';
import { AGENTS } from '../src/agents/agents.js';
import { HELPERS, analogs, featuresAt } from '../src/agents/helpers.js';
import { investigate, challengeRound, scores, report, intelligence, HEALTH_WEIGHTS, upcomingEvents } from '../src/agents/cio.js';
import { backtest, histModelAt } from '../src/agents/backtest.js';
import { FUND_FACTS } from '../src/agents/facts.js';

const STATE = { coverage: 70, leverage: 36.6, monthlyDist: 0.2205, repoSpread: 0.4 };
const setup = (opts) => {
  const data = makeData(opts);
  const store = makeStore(data, STATE, makeHistory());
  return { data, store, ctx: { state: STATE, leverage: 36.6, news: data.news, H: store.H } };
};

describe('math helpers', () => {
  it('RSI is 100 on a rising series and low on a falling one', () => {
    const up = Array.from({ length: 40 }, (_, i) => 10 + i);
    const dn = up.slice().reverse();
    expect(rsi(up).at(-1)).toBe(100);
    expect(rsi(dn).at(-1)).toBeLessThan(5);
  });
  it('moving average and Bollinger bands', () => {
    const x = [1, 2, 3, 4, 5];
    expect(sma(x, 5)).toBe(3);
    expect(sma(x, 6)).toBeNull();
    const b = bollinger(Array(20).fill(5).map((v, i) => v + (i % 2)), 20);
    expect(b.upper).toBeGreaterThan(b.mid);
    expect(std([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 2);
  });
  it('long-run spread percentile matches the published anchors', () => {
    expect(longRunOasPct(3.27)).toBeCloseTo(0.18, 1);
    expect(longRunOasPct(4.8)).toBeCloseTo(0.5, 2);
    expect(longRunOasPct(10)).toBeGreaterThan(0.9);
  });
});

describe('point-in-time store', () => {
  it('delays quarterly data until it was published', () => {
    const { store } = setup();
    const q = store.S.delinq;
    const first = q[0];
    // FRED dates the quarter's first day; the value must not be visible until ~135 days later
    expect(first.t).toBe(T(first.d) + 135 * DAY);
    const v = view(store, T(first.d) + 10 * DAY);
    expect(v.at('delinq')).toBeNull();
  });
  it('never returns observations after the view date', () => {
    const { store } = setup();
    const t = store.tNow - 200 * DAY;
    const v = view(store, t);
    for (const k of ['oas', 'price', 'sloos', 'claims']) {
      const x = v.at(k, 400);
      if (x) expect(x.t).toBeLessThanOrEqual(t);
      expect(v.rows(k, 5000).every((r) => r.t <= t)).toBe(true);
    }
    expect(idxAt([{ t: 10 }, { t: 20 }], 15)).toBe(0);
    expect(idxAt([{ t: 10 }, { t: 20 }], 5)).toBe(-1);
  });
  it('blocks agents from reading data they did not declare', () => {
    const { store } = setup();
    const v = view(store, store.tNow, ['oas'], 'test');
    expect(() => v.at('price')).toThrow(/undeclared/);
  });
});

describe('agents', () => {
  it('every agent returns a well-formed report without errors', () => {
    const { store, ctx } = setup();
    const R = investigate(store, store.tNow, ctx);
    expect(Object.keys(R).length).toBe(AGENTS.length + HELPERS.length);
    for (const r of Object.values(R)) {
      expect(r.error).toBeUndefined();
      expect(typeof r.headline).toBe('string');
      if (r.score != null) { expect(r.score).toBeGreaterThanOrEqual(0); expect(r.score).toBeLessThanOrEqual(100); }
      if (r.reversal != null) { expect(r.reversal).toBeGreaterThanOrEqual(0); expect(r.reversal).toBeLessThanOrEqual(1); }
      expect([-1, 0, 1]).toContain(r.direction);
      for (const f of r.findings) expect(['fact', 'estimate', 'missing']).toContain(f.kind);
    }
  });
  it('each agent only uses its declared series (independence)', () => {
    const { store, ctx } = setup();
    for (const a of [...AGENTS, ...HELPERS]) {
      const v = view(store, store.tNow, a.uses, a.id);
      expect(() => a.run(v, ctx)).not.toThrow();
    }
  });
  it('the credit agent investigates a junk-bond selloff concentrated in CCC bonds', () => {
    const { store, ctx } = setup({ shock: { days: 25, oas: 0.7, ccc: 2 } });
    const R = investigate(store, store.tNow, ctx);
    expect(R.credit.direction).toBe(-1);
    expect(R.credit.ev.conc).toBe('low-quality');
    expect(R.credit.headline).toMatch(/lower-quality/);
  });
  it('the payout agent makes no call before the figures were published', () => {
    const { store, ctx } = setup();
    const t = T(FUND_FACTS.fiscalYear.publishedBy) - 30 * DAY;
    const R = investigate(store, t, ctx);
    expect(R.distribution.score).toBeNull();
  });
});

describe('challenge round and chief', () => {
  it('lets the portfolio and skeptic agents challenge a narrow credit selloff', () => {
    const { store, ctx } = setup({ shock: { days: 25, oas: 0.7, ccc: 2 } });
    const R = investigate(store, store.tNow, ctx);
    const ch = challengeRound(R);
    expect(ch.some((c) => c.from === 'portfolio' && c.to === 'credit')).toBe(true);
    for (const c of ch) {
      expect(['upheld', 'partly upheld', 'rejected']).toContain(c.verdict);
      expect(c.response).toBeTruthy();
    }
    // an upheld challenge lowers the target's confidence
    const up = ch.find((c) => c.verdict === 'upheld');
    if (up) expect(R[up.to].confidence).toBeLessThan(R[up.to].confidence0);
  });
  it('health weights sum to 100 and scores stay in range', () => {
    expect(HEALTH_WEIGHTS.reduce((s, w) => s + w[1], 0)).toBe(100);
    const { store, ctx } = setup();
    const r = report(store, store.tNow, ctx);
    expect(r.health).toBeGreaterThanOrEqual(0); expect(r.health).toBeLessThanOrEqual(100);
    expect(r.reversal).toBeGreaterThanOrEqual(0); expect(r.reversal).toBeLessThanOrEqual(100);
    expect(r.narrative.length).toBeGreaterThan(100);
  });
  it('redistributes weight when an agent has no score', () => {
    const { store, ctx } = setup();
    const R = investigate(store, store.tNow, ctx);
    const a = scores(R).health;
    R.technical.score = null;
    const b = scores(R).health;
    expect(b).not.toBeNull();
    expect(Math.abs(a - b)).toBeLessThan(15);
  });
  it('builds history, alerts with agreeing/disagreeing agents, and accuracy', () => {
    const { store, ctx } = setup({ shock: { days: 25, oas: 0.7, ccc: 2 } });
    const I = intelligence(store, ctx, { days: 20, weeks: 30 });
    expect(I.daily.length).toBe(20);
    for (const a of I.now.alerts) { expect(a.what).toBeTruthy(); expect(Array.isArray(a.agree)).toBe(true); expect(typeof a.confirmed).toBe('boolean'); }
    expect(I.now.accuracy.length).toBeGreaterThan(5);
  });
  it('lists the confirmed 2027 FOMC dates', () => {
    const ev = upcomingEvents(T('2026-12-20'), 20);
    expect(ev.find((e) => e.date === '2027-01-27')?.status).toBe('confirmed');
  });
});

describe('stress tests', () => {
  it('leverage rises when NAV falls, and spread shocks scale with leverage', () => {
    const { store, ctx } = setup();
    const R = investigate(store, store.tNow, ctx);
    const S = Object.fromEntries(R.stress.scenarios.map((x) => [x.name, x]));
    const L = 0.366;
    expect(S['NAV −10%'].lev / 100).toBeCloseTo(L / (L + (1 - L) * 0.9), 3);
    expect(S['Spreads +200 bp'].navPct).toBeCloseTo(2 * S['Spreads +100 bp'].navPct, 6);
    expect(S['Spreads +100 bp'].navPct).toBeCloseTo(-3.5 / (1 - L), 3);
    expect(S['Financing +100 bp'].cov).toBeLessThan(FUND_FACTS.unii.coverageFytd);
  });
});

describe('history: no look-ahead', () => {
  it('pattern analogs only come from dates whose outcomes were already known', () => {
    const { store } = setup();
    const t = T('2020-06-05');
    const A = analogs(store.H, t);
    for (const a of A.analogs) expect(T(a.date)).toBeLessThanOrEqual(t - 365 * DAY);
  });
  it('the backtest signal at a date does not change when later data changes', () => {
    const H = makeStore({ series: {} }, {}, makeHistory()).H;
    const t = T('2016-02-12');
    const before = histModelAt(H, t);
    const fBefore = featuresAt(H, t);
    const H2 = Object.fromEntries(Object.entries(H).map(([k, s]) => [k, s && s.map((x) => (x.t > t ? { ...x, v: x.v * 3 } : x))]));
    expect(histModelAt(H2, t)).toEqual(before);
    expect(featuresAt(H2, t)).toEqual(fBefore);
  });
  it('produces episode results and strategy stats', () => {
    const H = makeStore({ series: {} }, {}, makeHistory()).H;
    const B = backtest(H);
    expect(B.episodes.length).toBe(6);
    expect(B.summary.hyBH.start).toBe('2008-01-04');
    expect(B.summary.pdiBH.start >= '2012-05-25').toBe(true);
  });
});
