import { describe, it, expect } from 'vitest';
import { makeData, makeHistory } from './fixture.js';
import { makeStore } from '../src/agents/store.js';
import { callOf, leanOf } from '../src/agents/calls.js';
import { forward, grade, gradeLean, replay, appendLedger, verifyLedger, gradeLedger, equity, longHistoryTests, COST } from '../src/agents/evaluate.js';
import { figureStatus } from '../src/agents/helpers.js';
import { investigate } from '../src/agents/cio.js';
import { DEFAULT_STATE } from '../src/engine.js';

const setup = (opts) => {
  const data = makeData(opts); const hist = makeHistory();
  const state = { ...DEFAULT_STATE };
  const store = makeStore(data, state, hist);
  return { data, hist, store, ctx: { state, leverage: 36.6, news: [], H: store.H } };
};

describe('call definitions', () => {
  it('maps scores to calls exactly as published', () => {
    expect(callOf(50, 60)).toBe('constructive');
    expect(callOf(44, 60)).toBe('neutral');
    expect(callOf(39, 80)).toBe('bearish');
    expect(callOf(44, 20)).toBe('bearish');
    expect(callOf(47, 30)).toBe('neutral');
    expect(callOf(null, 50)).toBe('neutral');
    expect(leanOf(50)).toBe(1); expect(leanOf(49)).toBe(-1); expect(leanOf(null)).toBe(0);
  });
  it('grades on excess return over cash', () => {
    expect(grade('constructive', { excess: 1 })).toBe('right');
    expect(grade('constructive', { excess: -1 })).toBe('wrong');
    expect(grade('bearish', { excess: -1 })).toBe('right');
    expect(grade('neutral', { excess: 5 })).toBe('not graded');
    expect(grade('bearish', null)).toBe('pending');
    expect(gradeLean(-1, { excess: 2 })).toBe('wrong');
  });
  it('forward return includes distributions and subtracts cash', () => {
    const { store } = setup();
    const t = store.S.price.at(-130).t;
    const f = forward(store.S, t, 60);
    const i = store.S.price.findIndex((x) => x.t >= t);
    const a = store.S.price[i], b = store.S.price[i + 60];
    const div = store.S.pdiDiv.filter((x) => x.t > a.t && x.t <= b.t).reduce((s, x) => s + x.v, 0);
    expect(div).toBeGreaterThan(0);
    expect(f.tr).toBeCloseTo(((b.v + div) / a.v - 1) * 100, 6);
    expect(f.excess).toBeCloseTo(f.tr - f.cash, 9);
    expect(forward(store.S, store.tNow, 20)).toBeNull(); // the future is not yet known
  });
});

describe('no look-ahead in the replay', () => {
  it('changing data after a date does not change the call made on that date', () => {
    const a = setup();
    const rowsA = replay(a.store, a.ctx, { stepDays: 91 });
    const b = setup();
    const cut = rowsA[1].t;
    for (const k of Object.keys(b.data.series)) for (const p of b.data.series[k]) if (Date.parse(p[0] + 'T00:00:00Z') > cut + 120 * 864e5) p[1] *= 1.37;
    const sb = makeStore(b.data, b.ctx.state, b.hist);
    const rowsB = replay(sb, { ...b.ctx, H: sb.H }, { stepDays: 91 });
    expect(rowsB[1].health).toBe(rowsA[1].health);
    expect(rowsB[1].reversal).toBe(rowsA[1].reversal);
  });
});

describe('walk-forward', () => {
  it('settings chosen for a year ignore that year and later', () => {
    const h1 = makeHistory();
    const h2 = makeHistory();
    for (const k of Object.keys(h2.series)) for (const p of h2.series[k]) if (p[0] >= '2016-01-01' && typeof p[1] === 'number') p[1] = p[1] * (1 + 0.3 * Math.sin(Date.parse(p[0]) / 1e9));
    const s1 = makeStore(makeData(), { ...DEFAULT_STATE }, h1), s2 = makeStore(makeData(), { ...DEFAULT_STATE }, h2);
    const a = longHistoryTests(s1.H), b = longHistoryTests(s2.H);
    for (const y of [2010, 2012, 2014, 2016]) expect(b.chosen[y]).toEqual(a.chosen[y]);
  }, 120000);
});

describe('trading costs', () => {
  it('each switch costs 0.10%', () => {
    const grid = [0, 1, 2, 3, 4], tr = [1, 1, 1, 1, 1];
    const e = equity(grid, tr, [true, false, true, true, true], {}, 0, 4);
    expect(e.switches).toBe(2);
    expect(e.curve.at(-1)).toBeCloseTo((1 - COST) ** 2, 10);
  });
});

describe('prediction ledger', () => {
  it('builds a verifiable hash chain and detects tampering', async () => {
    let L = [];
    for (const [d, c] of [['2026-12-16', 'neutral'], ['2026-12-17', 'bearish'], ['2026-12-18', 'constructive']]) L = (await appendLedger(L, { date: d, call: c, health: 50, reversal: 50 })).entries;
    expect(L).toHaveLength(3);
    expect(L[1].prevHash).toBe(L[0].hash);
    expect((await verifyLedger(L)).ok).toBe(true);
    const again = await appendLedger(L, { date: '2026-12-18', call: 'bearish' });
    expect(again.added).toBe(false); // one call per day, never overwritten
    const edited = structuredClone(L); edited[1].call = 'constructive';
    expect((await verifyLedger(edited)).ok).toBe(false);
    expect((await verifyLedger([L[0], L[2]])).ok).toBe(false); // a deleted entry breaks the chain
  });
  it('grades ledger entries once enough time has passed', async () => {
    const { store } = setup();
    const d = store.S.price.at(-150).d;
    const L = (await appendLedger([], { date: d, call: 'constructive', lean: 1 })).entries;
    const g = gradeLedger(L, store)[0].results;
    expect(['right', 'wrong']).toContain(g[60].result);
    expect(g[120].result).not.toBe('pending');
  });
});

describe('data quality', () => {
  it('flags failed, carried, stale, conflicting and verified figures', () => {
    const gen = '2026-12-18T22:00:00Z';
    const q = (src, chk, an) => figureStatus({ sources: { x: src }, checks: chk ? { x: chk } : {}, anomalies: an ? { x: an } : {}, generatedAt: gen }, 'x');
    expect(q({ ok: false, error: 'down' }).status).toBe('failed');
    expect(q({ ok: true, last: '2026-12-18', carried: true }).status).toBe('stale');
    expect(q({ ok: true, last: '2026-12-01' }).status).toBe('stale');
    expect(q({ ok: true, last: '2026-12-18' }, { status: 'conflict', with: 'Treasury', diff: 0.1 }).status).toBe('conflict');
    expect(q({ ok: true, last: '2026-12-18' }, null, { change: '+3', date: '2026-12-18' }).status).toBe('abnormal');
    expect(q({ ok: true, last: '2026-12-18' }, { status: 'verified', with: 'Treasury' }).status).toBe('verified');
    expect(q({ ok: true, last: '2026-12-18' }).status).toBe('single source');
  });
  it('the data-quality agent notices a figure carried over from a failed download', () => {
    const { store, ctx, data } = setup();
    const sources = structuredClone(data.sources); sources.oas.carried = true;
    const R = investigate(store, store.tNow, { ...ctx, quality: { sources, checks: {}, anomalies: {}, generatedAt: '2026-12-18T22:00:00Z' } });
    expect(R.quality.ev.bad.length).toBeGreaterThan(0);
  });
});

import { bottomFinder, signsOnGrid, weeklyGrid, trOnGrid, bottomFires } from '../src/agents/bottom.js';
describe('bottom finder', () => {
  it('runs on long history and never uses later data for an earlier week', () => {
    const h = makeHistory(); const st = makeStore(makeData(), {}, h);
    const B = bottomFinder(st.H);
    expect(B).not.toBeNull();
    expect(B.count).toBeGreaterThanOrEqual(0); expect(B.count).toBeLessThanOrEqual(4);
    const grid = weeklyGrid(st.H), tr = trOnGrid(st.H.pdi, st.H.pdiDiv, grid);
    const a = bottomFires(signsOnGrid(st.H, grid, tr)).on;
    const h2 = makeHistory();
    for (const k of Object.keys(h2.series)) for (const p of h2.series[k]) if (p[0] >= '2019-01-01') p[1] *= 1.5;
    const st2 = makeStore(makeData(), {}, h2), tr2 = trOnGrid(st2.H.pdi, st2.H.pdiDiv, grid);
    const b = bottomFires(signsOnGrid(st2.H, grid, tr2)).on;
    const cut = grid.findIndex((t) => t >= Date.parse('2018-12-01'));
    expect(b.slice(0, cut)).toEqual(a.slice(0, cut));
  });
});

describe('bottom & reversal stages', () => {
  it('assigns one of five stages and reports what followed each', () => {
    const st = makeStore(makeData(), {}, makeHistory());
    const B = bottomFinder(st.H);
    expect([0, 1, 2, 3, 4]).toContain(B.stage);
    expect(B.stageStats).toHaveLength(5);
    expect(B.stageStats.reduce((s, x) => s + x.weeks, 0)).toBeGreaterThan(100);
  });
});
