// ---------------------------------------------------------------------------
// Runs after fetch-data in GitHub Actions:
//  1. Replays the agent system, measures accuracy, calibration and each agent's contribution
//  2. Runs walk-forward and held-out tests of the long-history rules vs simple benchmarks
//  3. Records today's call in the permanent ledger (append-only, hash-chained)
//  4. Appends a data audit record
// Writes public/evaluation.json, public/ledger.json, public/audit.json, and the
// permanent copies in ./databranch (committed to the `data` branch by the workflow).
// ---------------------------------------------------------------------------
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { makeStore } from '../src/agents/store.js';
import { report } from '../src/agents/cio.js';
import { ALL_AGENTS } from '../src/agents/cio.js';
import { figureStatus, KEY_FIGURES } from '../src/agents/helpers.js';
import { bottomFinder } from '../src/agents/bottom.js';
import { DEFAULT_STATE } from '../src/engine.js';
import { replay, summarizeReplay, agentRecords, ablation, longHistoryTests, componentAblation, appendLedger, verifyLedger, gradeLedger, MODEL_VERSION, CALL_RULES, leanOf } from '../src/agents/evaluate.js';

import { STAGES } from '../src/agents/bottom.js';
// Opens an issue on the GitHub repo when the bottom & reversal stage changes; GitHub notifies the repo owner.
async function alertStageChange(from, BF) {
  const token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY;
  const up = BF.stage > from;
  const title = `PDI Tracker: ${STAGES[from].name} → ${STAGES[BF.stage].name} (${BF.asOf})`;
  const body = [
    `**Bottom & reversal stage changed ${up ? 'up' : 'down'}: ${STAGES[from].name} → ${STAGES[BF.stage].name}.**`, '',
    STAGES[BF.stage].plain, '',
    `- Signs showing: ${BF.count} of 4 (3 or more = bottom signal): ${BF.today.filter((x) => x.recent).map((x) => x.label).join(', ') || 'none'}`,
    `- PDI ${Math.abs(BF.drawdown).toFixed(0)}% below its 1-year high; ${BF.aboveTrend ? 'above' : 'below'} its 40-week average`,
    `- In past weeks at this stage, PDI was higher 6 months later ${Math.round((BF.stageStats[BF.stage].upShare || 0) * 100)}% of the time (average ${BF.stageStats[BF.stage].avg26?.toFixed(1)}%).`, '',
    'Details: https://account3832.github.io/pdi-tracker/#bottom', '',
    '_Automated research alert, not investment advice. Close this issue once read._',
  ].join('\n');
  console.log('ALERT:', title);
  if (!token || !repo) { console.log('No GitHub token; alert not sent.'); return; }
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/issues`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: JSON.stringify({ title, body, labels: ['alert'] }) });
    console.log(r.ok ? 'Alert issue opened.' : `Alert failed: HTTP ${r.status}`);
  } catch (e) { console.log('Alert failed:', e.message); }
}
const readJson = async (p, fb) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return fb; } };
const DB = 'databranch';

const data = await readJson('public/data.json');
const hist = await readJson('public/history.json');
if (!data?.series?.price || data.sample) { console.log('No live data; skipping evaluation.'); process.exit(0); }

const state = { ...DEFAULT_STATE };
const store = makeStore(data, state, hist);
const quality = { sources: data.sources, checks: data.checks, anomalies: data.anomalies, generatedAt: data.generatedAt };
const ctx = { state, leverage: state.leverage, news: data.news || [], H: store.H, quality };

const t0 = Date.now();
const rows = replay(store, ctx);
const summary = summarizeReplay(rows);
const records = agentRecords(rows);
const ids = ALL_AGENTS.map((a) => a.id).filter((id) => !['stress', 'pattern', 'quality', 'referee'].includes(id));
const abl = ablation(store, ctx, ids, rows);
console.log(`Replay ${rows.length} weeks + ablation in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const lh = longHistoryTests(store.H);
const comp = componentAblation(store.H);
console.log(`Long-history tests done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

const evaluation = {
  generatedAt: new Date().toISOString(), modelVersion: MODEL_VERSION, callRules: CALL_RULES,
  replay: summary, agentRecords: records, ablation: abl,
  replayRows: rows.map((r) => ({ d: r.date, h: r.health, r: r.reversal, c: r.call, l: r.lean, x60: r.fwd[60] ? +r.fwd[60].excess.toFixed(2) : null })),
  longHistory: lh && { holdoutParams: lh.holdoutParams, holdoutFrom: lh.holdoutFrom, chosen: lh.chosen, pdiFullPeriod: lh.pdiFullPeriod, holdout: lh.holdout, hygWalkForward: lh.hygWalkForward,
    curve: { start: lh.grid[lh.curves.start], dates: lh.grid.slice(lh.curves.start), hold: lh.curves.pdiHold.map((x) => +x.toFixed(4)), wf: lh.curves.pdiWF.map((x) => +x.toFixed(4)) } },
  componentAblation: comp,
};

// Today's call, made with the fresh evaluation available to the referee
ctx.evaluation = evaluation;
const now = report(store, store.tNow, ctx);
const BF = bottomFinder(store.H);
evaluation.bottomFinder = BF && { summary: BF.summary, bottoms: BF.bottoms, signals: BF.signals, asOf: BF.asOf, count: BF.count, active: BF.active };
const P = store.S.price.at(-1), N = store.S.nav?.at(-1);

if (!existsSync(DB)) await mkdir(DB, { recursive: true });
let ledger = await readJson(`${DB}/ledger.json`, null);
if (!ledger) ledger = await readJson('public/ledger.json', []); // first run fallback
const check = await verifyLedger(ledger);
if (!check.ok) { console.error('LEDGER INTEGRITY FAILURE — not modifying it:', check); process.exitCode = 1; }
else {
  const rec = {
    date: now.date, recordedAt: new Date().toISOString(), modelVersion: MODEL_VERSION,
    call: now.call, lean: leanOf(now.health), health: now.health, reversal: now.reversal, confidence: +now.confidence.toFixed(3),
    healthClass: now.healthClass, reversalClass: now.reversalClass,
    priceAtCall: P?.v, navAtCall: N?.v, dataGeneratedAt: data.generatedAt,
    dataIssues: now.agents.quality?.ev?.bad || [],
    bottomSigns: BF?.count ?? null, bottomStage: BF?.stage ?? null, bottomSignal: BF ? (BF.active ? 'on' : 'off') : null, bottomRule: BF?.rule.version,
  };
  const prevStage = [...ledger].reverse().find((e) => e.bottomStage != null)?.bottomStage;
  const res = await appendLedger(ledger, rec);
  if (res.added && BF && prevStage != null && prevStage !== BF.stage) await alertStageChange(prevStage, BF);
  ledger = res.entries;
  console.log(res.added ? `Recorded call for ${rec.date}: ${rec.call} (health ${rec.health}, reversal ${rec.reversal})` : `Call for ${rec.date} already recorded; unchanged.`);
}
await writeFile(`${DB}/ledger.json`, JSON.stringify(ledger, null, 1));
await writeFile('public/ledger.json', JSON.stringify(ledger));
evaluation.ledger = { integrity: await verifyLedger(ledger), graded: gradeLedger(ledger, store).map(({ results, date, call, lean, health, reversal, confidence, priceAtCall, recordedAt, hash, modelVersion }) => ({ date, call, lean, health, reversal, confidence, priceAtCall, recordedAt, hash, modelVersion, results })) };
await writeFile('public/evaluation.json', JSON.stringify(evaluation));

// Audit trail: what every key figure was, where it came from and whether it passed checks
const audit = await readJson(`${DB}/audit.json`, []);
audit.push({
  runAt: data.generatedAt,
  figures: Object.keys(KEY_FIGURES).map((k) => {
    const s = data.sources?.[k] || {}; const st = figureStatus(quality, k);
    return { key: k, value: data.series[k]?.at(-1)?.[1] ?? null, obsDate: data.series[k]?.at(-1)?.[0] ?? null, source: s.source, retrievedAt: s.retrievedAt || null, status: st.status, note: st.note, check: data.checks?.[k] || null };
  }),
  manual: { coverage: state.coverage, leverage: state.leverage, monthlyDist: state.monthlyDist, note: 'Hand-entered PIMCO figures (see src/agents/facts.js for sources and dates)' },
});
while (audit.length > 1500) audit.shift();
await writeFile(`${DB}/audit.json`, JSON.stringify(audit));
await writeFile('public/audit.json', JSON.stringify(audit.slice(-60)));
const hb = summary?.byHorizon?.find((x) => x.horizon === 60);
console.log(`60-day: lean accuracy ${hb?.leanAccuracy != null ? (hb.leanAccuracy * 100).toFixed(0) + '%' : 'n/a'}, calls graded ${hb?.graded}, base rate ${hb?.baseRate != null ? (hb.baseRate * 100).toFixed(0) + '%' : 'n/a'}`);
console.log('Hold-out:', lh?.holdout?.rows.map((r) => `${r.name}: ${r.cagr?.toFixed(1)}%/yr, Sharpe ${r.sharpe?.toFixed(2)}, worst ${r.maxDD?.toFixed(0)}%`).join(' | '));
