import React, { useEffect, useMemo, useState } from 'react';
import { Gloss } from './Jargon.jsx';
import { makeStore } from './agents/store.js';
import { intelligence, changesSince, upcomingEvents, HEALTH_CLASSES, REVERSAL_CLASSES, classOf } from './agents/cio.js';
import { backtest, BT_COMPONENTS } from './agents/backtest.js';
import { FEATURES } from './agents/helpers.js';
import { FUND_FACTS } from './agents/facts.js';
import { LineChart } from './Charts.jsx';
import { Defs } from './Jargon.jsx';

const fmtD = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
const tone = (s) => (s == null ? 'neutral' : s >= 60 ? 'good' : s >= 40 ? 'warn' : 'bad');
const dirLabel = (d) => (d > 0 ? 'Improving' : d < 0 ? 'Deteriorating' : 'Stable / mixed');
const dirTone = (d) => (d > 0 ? 'good' : d < 0 ? 'bad' : 'neutral');
const pc = (x, d = 1) => (x == null ? '—' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}%`);
const KIND = { fact: 'Reported fact', estimate: 'Estimate', missing: 'Missing data' };

function ScoreTileInner({ label, score, cls, sub, scale }) {
  return (
    <div className={`ai-score t-${tone(score)}`}>
      <div className="ai-score-label">{label}</div>
      <div className="ai-score-val">{score ?? '—'}<span>/100</span></div>
      <div className="ai-score-cls">{cls}</div>
      <div className="ai-scale">
        {scale.slice().reverse().map(([th, name], i, arr) => {
          const hi = i + 1 < arr.length ? arr[i + 1][0] : 101;
          const on = score != null && score >= th && score < hi;
          return <span key={name} className={on ? 'on' : ''} style={{ flex: hi - th }} title={`${th}–${Math.min(100, hi - 1)}: ${name}`} />;
        })}
      </div>
      {sub && <div className="ai-score-sub">{sub}</div>}
    </div>
  );
}

// Plain-English key for a 0-100 bar chart
function ScaleKeyInner({ zero, hundred, bands, overall }) {
  return (
    <div className="ai-key">
      <div className="ai-key-ends"><span><b>0</b> = {zero}</span><span><b>100</b> = {hundred}</span></div>
      <ul className="ai-key-bands">
        {bands.map(([cls, range, text]) => <li key={range}><span className={`ai-key-sw f-${cls}`} /><b>{range}</b> {text}</li>)}
      </ul>
      {overall && <p className="muted small">{overall}</p>}
    </div>
  );
}
const CLUSTER_PLAIN = {
  credit: 'Junk-bond spreads: are they stopping widening and starting to narrow after stress?',
  early: 'Early-warning checks: are the small signs that come before trouble absent?',
  rates: 'Rates and borrowing: are short rates and funding costs easing for PDI?',
  skeptic: 'Broadness test: is any stress confined to junk bonds rather than spreading?',
  portfolio: 'PDI’s holdings: how much of the fund sits in segments that are improving?',
  macro: 'Economy: jobs, inflation, banks and recession gauges.',
  fund: 'PDI itself: cheap valuation with the price recovering, and the payout outlook.',
  mortgage: 'Housing and mortgages: home prices, delinquencies, mortgage spreads.',
  history: 'Past look-alikes: what happened after the most similar past conditions.',
  technical: 'Chart: price trend, momentum and volume (least reliable, lowest weight).',
};

function AgentCardInner({ a, open, onToggle, acc }) {
  return (
    <div className={`ai-agent ${open ? 'open' : ''}`}>
      <button className="ai-agent-head" onClick={onToggle} aria-expanded={open}>
        <span className={`ai-dot d-${a.score == null ? dirTone(a.direction) : tone(a.score)}`} />
        <span className="ai-agent-name"><span className="ai-n">{a.helper ? 'Helper' : `Agent ${a.n}`}</span>{a.name}</span>
        <span className="ai-agent-score">{a.score ?? '—'}</span>
        <span className={`chip c-${dirTone(a.direction)}`}>{dirLabel(a.direction)}</span>
      </button>
      <p className="ai-agent-headline">{a.headline}</p>
      <div className="ai-agent-meta">
        <span>Confidence {Math.round(a.confidence * 100)}%{a.confidence < a.confidence0 - 0.01 ? ` (was ${Math.round(a.confidence0 * 100)}% before challenges)` : ''}</span>
        {a.challengesIn.length > 0 && <span>· challenged {a.challengesIn.length}×</span>}
        {acc?.hitRate != null && <span>· its direction matched PDI vs cash {Math.round(acc.hitRate * 100)}% of {acc.calls} past weeks (in-sample)</span>}
      </div>
      {open && (
        <div className="ai-agent-body">
          <div className="ai-persp"><b>Perspective:</b> {a.perspective}</div>
          {a.steps?.length > 0 && (
            <ol className="ai-steps">
              {a.steps.map((s, i) => (
                <li key={i}><span className={`ai-sign s${s.sign}`}>{s.sign > 0 ? '+' : s.sign < 0 ? '−' : '·'}</span><div><b>{s.q}</b><p>{s.a}</p></div></li>
              ))}
            </ol>
          )}
          {a.findings?.length > 0 && (
            <ul className="ai-findings">
              {a.findings.map((f, i) => <li key={i}><span className={`kind k-${f.kind}`}>{KIND[f.kind]}</span>{f.text}{f.asOf ? <em> (as of {fmtD(f.asOf)})</em> : null}</li>)}
            </ul>
          )}
          {a.challengesIn.map((c, i) => (
            <div key={i} className="ai-challenge-mini"><b>Challenged by {c.fromName || c.from}</b> ({c.verdict}): {c.objection}</div>
          ))}
          <Defs open texts={[a.headline, a.perspective, ...(a.steps || []).flatMap((x) => [x.q, x.a]), ...(a.findings || []).map((f) => f.text)]} />
          <div className="ai-fresh">
            {a.freshness.map((f) => (
              <span key={f.key} className={`fr fr-${f.status}`} title={f.source}>{f.label}{f.last ? ` · ${fmtD(f.last)}` : ''}{f.lagged ? ' (published later)' : ''}{f.status !== 'fresh' ? ` · ${f.status}` : ''}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function IntelligenceInner({ data, s }) {
  const [hist, setHist] = useState(null);
  const [ev, setEv] = useState(null);
  const [histErr, setHistErr] = useState(false);
  const [view, setView] = useState('daily');
  const [open, setOpen] = useState({});
  const [showAllChallenges, setShowAll] = useState(false);

  useEffect(() => {
    if (!data || data.sample) return;
    fetch(`./history.json?t=${Date.now()}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
      .then(setHist)
      .catch(() => setHistErr(true));
    fetch(`./evaluation.json?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setEv).catch(() => {});
  }, [data]);

  const lev = s.leverage ?? FUND_FACTS.leverage.value;
  const I = useMemo(() => {
    if (!data?.series?.oas) return null;
    const store = makeStore(data, s, hist);
    const quality = { sources: data.sources, checks: data.checks, anomalies: data.anomalies, generatedAt: data.generatedAt };
    const ctx = { state: s, leverage: lev, news: data.news || [], H: store.H, quality, evaluation: ev };
    return { ...intelligence(store, ctx), store };
  }, [data, hist, ev, lev, s.coverage, s.repoSpread, s.monthlyDist]);
  const BT = useMemo(() => (I && hist ? backtest(I.store.H) : null), [I, hist]);

  if (!I) return <div className="empty">The agents start once the data feed has loaded.</div>;
  const n = I.now;
  const A = n.agents;
  const series = view === 'daily' ? I.daily : view === 'weekly' ? I.weekly : I.weekly.filter((_, i, arr) => (arr.length - 1 - i) % 4 === 0);
  const prev = series.at(-2);
  const changes = changesSince(n, prev);
  const accList = ev?.agentRecords?.length ? ev.agentRecords : n.accuracy || [];
  const accBy = Object.fromEntries(accList.map((x) => [x.id, x]));
  const order = ['credit', 'spreads', 'portfolio', 'rates', 'mortgage', 'valuation', 'distribution', 'leverage', 'technical', 'macro', 'stress', 'conflicts', 'early', 'pattern', 'skeptic', 'quality', 'baserate', 'referee'];
  const events = upcomingEvents(I.store.tNow);
  const stress = A.stress?.scenarios || [];
  const pat = A.pattern?.pattern;
  const chs = showAllChallenges ? n.challenges : n.challenges.slice(0, 6);

  return (
    <div className="ai">
      {/* CIO briefing */}
      <div className="ai-brief panel">
        <div className="ai-brief-text">
          <div className="ai-eyebrow">Chief Investment Intelligence Officer · report for {fmtD(n.date)}</div>
          <p className="ai-narrative">{n.narrative}</p>
          <Defs texts={[n.narrative]} title="What the words in this briefing mean" />
          <div className="ai-brief-meta">
            <span>Today’s call: <b>{{ constructive: 'Constructive', bearish: 'Cautious', neutral: 'Neutral' }[n.call] || 'Neutral'}</b> (<a href="#record">rules and track record</a>)</span>
            <span>Confidence <b>{Math.round(n.confidence * 100)}%</b> <span className="muted">(how complete, fresh and consistent the evidence is, not the chance of being right)</span></span>
            <span>{n.agreement.up} agents improving · {n.agreement.dn} deteriorating · {n.agreement.flat} stable</span>
            <span>{n.challenges.length} challenges in the debate round</span>
          </div>
        </div>
        <div className="ai-brief-scores">
          <ScoreTile label="PDI Credit Health" score={n.health} cls={n.healthClass} scale={HEALTH_CLASSES} sub="Weighted: credit 25 · portfolio 20 · payout 15 · valuation 15 · rates 10 · momentum 10 · liquidity 5" />
          <ScoreTile label="Reversal Conditions" score={n.reversal} cls={n.reversalClass} scale={REVERSAL_CLASSES}
            sub={`${n.confirmation?.reversalConfirmed ? `Confirmed: held for ${n.confirmation.reversalDays} trading days` : 'Preliminary: needs 10 trading days in this band'}. Strength of evidence, not a probability.`} />
        </div>
      </div>

      {/* Changes + history */}
      <div className="ai-grid2">
        <div className="panel">
          <div className="ai-row-head">
            <h3>What changed</h3>
            <div className="seg-tabs" role="tablist">
              {[['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']].map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}
            </div>
          </div>
          <p className="muted small">Since the previous {view === 'daily' ? 'trading day' : view === 'weekly' ? 'week' : 'month'} ({fmtD(prev?.date)}).</p>
          {changes.length ? <ul className="ai-changes">{changes.map((c, i) => <li key={i} className={`s${c.sign}`}>{c.text}</li>)}</ul> : <p className="muted">No change in scores or agent conclusions.</p>}
        </div>
        <div className="panel">
          <h3>Score history</h3>
          <LineChart height={220} format={(x) => x.toFixed(0)} ariaLabel="Credit Health and Reversal Conditions scores over time"
            series={[
              { name: 'Health', color: '#257de0', data: series.filter((x) => x.health != null).map((x) => [x.date, x.health]) },
              { name: 'Reversal', color: '#f47230', data: series.filter((x) => x.reversal != null).map((x) => [x.date, x.reversal]) },
            ]} />
          <p className="muted small">History is replayed with only the data published by each date. The payout and pattern agents sit out dates before their sources existed.</p>
        </div>
      </div>

      {/* Alerts */}
      <div className="panel">
        <h3>Alerts</h3>
        {n.alerts.length === 0 ? <p className="muted">No alerts.</p> : (
          <div className="ai-alerts">
            {n.alerts.map((a, i) => (
              <div key={i} className={`ai-alert al-${a.level}`}>
                <div className="ai-alert-head"><b>{a.title}</b><span className={`chip ${a.confirmed ? 'c-good' : 'c-neutral'}`}>{a.confirmed ? 'Confirmed' : 'Preliminary'}</span></div>
                <dl>
                  <dt>What changed</dt><dd>{a.what}</dd>
                  <dt>Why it matters</dt><dd>{a.why}</dd>
                  <dt>Data</dt><dd>{a.data}</dd>
                  <dt>Agents agreeing</dt><dd>{a.agree.join(', ') || '—'}</dd>
                  <dt>Agents disagreeing</dt><dd>{a.disagree.join(', ') || '—'}</dd>
                </dl>
                <Defs texts={[a.title, a.what, a.why]} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Top movers */}
      <div className="ai-grid2">
        <div className="panel"><h3>Top improving indicators</h3>
          {n.improving.length ? <ul className="ai-top">{n.improving.map((f, i) => <li key={i}><span className="chip c-good">{f.agent}</span><b>{f.q}</b> {f.a}</li>)}</ul> : <p className="muted">Nothing is clearly improving.</p>}
          <Defs texts={n.improving.map((f) => f.q + ' ' + f.a)} />
        </div>
        <div className="panel"><h3>Top deteriorating indicators</h3>
          {n.deteriorating.length ? <ul className="ai-top">{n.deteriorating.map((f, i) => <li key={i}><span className="chip c-bad">{f.agent}</span><b>{f.q}</b> {f.a}</li>)}</ul> : <p className="muted">Nothing is clearly deteriorating.</p>}
          <Defs texts={n.deteriorating.map((f) => f.q + ' ' + f.a)} />
        </div>
      </div>

      {/* How the scores are built */}
      <div className="ai-grid2">
        <div className="panel">
          <h3>Credit Health, piece by piece</h3>
          <p className="small">Each bar scores one part of PDI’s credit health on its own 0–100 scale, from the agents that cover it. The % is how much that part counts toward the overall score.</p>
          <ScaleKey zero="conditions are as bad for PDI as the agents measure (e.g. spreads blowing out, payout far from earned)" hundred="conditions are as supportive as they get" bands={[['good', '60–100', 'Supportive: this part is helping PDI'], ['warn', '40–59', 'Mixed: roughly neutral, no clear help or harm'], ['bad', '0–39', 'Weak: this part is hurting PDI']]} />
          {n.parts.map((p) => (
            <div key={p.name} className="ai-bar">
              <span>{p.name} <em>({p.weight}%)</em></span>
              <div className="ai-bar-track"><div className={`ai-bar-fill f-${tone(p.score)}`} style={{ width: `${p.score ?? 0}%` }} /></div>
              <b>{p.score ?? '—'}</b>
            </div>
          ))}
          <p className="muted small">The overall Credit Health score is the weighted total: 80–100 Strong, 65–79 Healthy, 50–64 Mixed, 35–49 Weak, 0–34 Severe deterioration. Each part blends its agents by their confidence after the challenge round, so an agent whose conclusion was successfully challenged counts for less.</p>
        </div>
        <div className="panel">
          <h3>Reversal evidence by independent group</h3>
          <p className="small">Each bar shows how strongly one independent line of evidence says conditions are turning for the better. It measures signs of a turn, not how good things are: calm markets with nothing to recover from also score low.</p>
          <ScaleKey zero="no sign of a turn, or things are still getting worse" hundred="this group shows a clear, textbook recovery signal" bands={[['good', '60–100', 'Strong evidence of a turn from this group'], ['warn', '40–59', 'Some evidence: early or partial'], ['bad', '0–39', 'Little or no evidence of a turn']]} />
          {n.clusters.sort((a, b) => b.weight - a.weight).map((c) => (
            <div key={c.cluster} className="ai-bar">
              <span title={CLUSTER_PLAIN[c.cluster]}>{c.cluster[0].toUpperCase() + c.cluster.slice(1)} <em>({c.agents.map((id) => A[id]?.short).join(', ')})</em><small className="ai-bar-why">{CLUSTER_PLAIN[c.cluster]}</small></span>
              <div className="ai-bar-track"><div className={`ai-bar-fill f-${tone(c.value * 100)}`} style={{ width: `${c.value * 100}%` }} /></div>
              <b>{Math.round(c.value * 100)}</b>
            </div>
          ))}
          <p className="muted small">The overall Reversal Conditions score combines the groups: 0–24 no meaningful reversal evidence, 25–49 early stabilization, 50–69 potential reversal, 70–84 strong reversal evidence, 85–100 broad-based recovery evidence. It is the strength of the evidence, not the chance of a recovery. Agents reading the same data count as one vote, so two spread agents can’t double-count one move, and groups are weighted by how reliable that kind of evidence has been.</p>
        </div>
      </div>

      {/* Agents */}
      <div className="ai-row-head"><h3 className="ai-h">The agents</h3><button className="link-btn" onClick={() => setOpen(Object.keys(open).length ? {} : Object.fromEntries(order.map((k) => [k, true])))}>{Object.keys(open).length ? 'Collapse all' : 'Expand all'}</button></div>
      <p className="muted small">Each agent investigates on its own data, without seeing the others. Open one to see its questions, evidence, the challenges it faced and how fresh its data is.</p>
      <div className="ai-agents">
        {order.filter((k) => A[k]).map((k) => <AgentCard key={k} a={A[k]} acc={accBy[k]} open={!!open[k]} onToggle={() => setOpen((o) => { const x = { ...o }; if (x[k]) delete x[k]; else x[k] = true; return x; })} />)}
      </div>

      {/* Debate */}
      <div className="panel">
        <h3>The challenge round</h3>
        <p className="muted small">After investigating, each agent tests the others’ conclusions against its own evidence. The challenged agent answers with its strongest evidence, and the chief rules on each challenge by weighing how reliable and how confident each side is. Upheld challenges lower the target’s influence on the scores.</p>
        {n.challenges.length === 0 ? <p className="muted">No agent disputed another’s conclusion today.</p> : (
          <div className="ai-debate">
            {chs.map((c, i) => (
              <div key={i} className="ai-debate-row">
                <div className="ai-debate-who"><b>{A[c.from]?.short}</b> challenges <b>{A[c.to]?.short}</b><span className={`chip c-${c.verdict === 'upheld' ? 'bad' : c.verdict === 'rejected' ? 'neutral' : 'warn'}`}>{c.verdict}</span></div>
                <p><span className="muted">On “{c.claim}”:</span> {c.objection}</p>
                <p className="ai-resp">{c.response}</p>
              </div>
            ))}
            <Defs texts={n.challenges.flatMap((c) => [c.claim, c.objection, c.response])} />
            {n.challenges.length > 6 && <button className="link-btn" onClick={() => setShowAll(!showAllChallenges)}>{showAllChallenges ? 'Show fewer' : `Show all ${n.challenges.length}`}</button>}
          </div>
        )}
      </div>

      {/* Payout, valuation, stress */}
      <div className="ai-grid2">
        <div className="panel">
          <h3>Distribution sustainability</h3>
          <div className="ai-kv">
            <div><span>Coverage (verified)</span><b className={A.distribution?.ev.coverage < 85 ? 'neg' : ''}>{A.distribution?.ev.coverage?.toFixed(0) ?? '—'}%</b><em>PIMCO UNII, {fmtD(FUND_FACTS.unii.asOf)}</em></div>
            <div><span>Return of capital FY2026</span><b>${FUND_FACTS.fiscalYear.roc.toFixed(2)}</b><em>of ${FUND_FACTS.fiscalYear.totalDist.toFixed(2)} paid</em></div>
            <div><span>Undistributed income</span><b className="neg">−${Math.abs(FUND_FACTS.unii.uniiPerShare).toFixed(2)}</b><em>per share</em></div>
            <div><span>Borrowing cost share</span><b>{((FUND_FACTS.fiscalYear.interestExpense / FUND_FACTS.fiscalYear.totalIncome) * 100).toFixed(0)}%</b><em>of total income</em></div>
          </div>
          <p className="small">{A.distribution?.headline}</p>
        </div>
        <div className="panel">
          <h3>NAV versus market price</h3>
          <div className="ai-kv">
            <div><span>{(A.valuation?.ev.prem ?? 0) < 0 ? 'Discount' : 'Premium'}</span><b>{pc(A.valuation?.ev.prem, 2)}</b><em>~3-yr avg {pc(A.valuation?.ev.avgPrem)}</em></div>
            <div><span>Z-score</span><b>{A.valuation?.ev.zAll?.toFixed(1) ?? '—'}</b><em>vs ~3 years</em></div>
            <div><span>Price vs NAV, 4 wks</span><b>{pc(A.valuation?.ev.gap)}</b><em>positive = price leading</em></div>
            <div><span>1-yr total return</span><b>{pc(A.valuation?.ev.t12)}</b><em>NAV {pc(A.valuation?.ev.tn12)}</em></div>
          </div>
          <p className="small">{A.valuation?.headline}</p>
        </div>
      </div>

      <div className="panel">
        <h3>Stress tests</h3>
        <p className="muted small">Hypothetical scenarios, not forecasts. Assumes spread duration 3.5 years, rate duration 2.5 years, leverage {lev.toFixed(1)}%, verified coverage {FUND_FACTS.unii.coverageFytd}%; losses are linear, so large shocks may be worse.</p>
        <div className="table-scroll"><table className="ai-table">
          <thead><tr><th>Scenario</th><th>NAV</th><th>NAV after</th><th>Price after*</th><th>Leverage</th><th>Coverage</th><th>Assumption</th></tr></thead>
          <tbody>{stress.map((x) => <tr key={x.name}><td>{x.name}</td><td className={x.navPct < 0 ? 'neg' : 'pos'}>{pc(x.navPct)}</td><td>${x.nav.toFixed(2)}</td><td>${x.price.toFixed(2)}</td><td>{x.lev.toFixed(1)}%</td><td>{x.cov.toFixed(0)}%</td><td className="muted">{x.note}</td></tr>)}</tbody>
        </table></div>
        <p className="muted small">* Keeps today’s discount except where noted.</p>
      </div>

      {/* Pattern */}
      <div className="panel">
        <h3>Historical patterns</h3>
        {!hist ? <p className="muted">{histErr ? 'Long history is not available yet (it is created on the next data update).' : 'Loading long history…'}</p> : !pat ? <p className="muted">Not enough history to compare.</p> : (
          <>
            <p className="small">{A.pattern.headline}</p>
            <div className="ai-grid2">
              <div className="table-scroll"><table className="ai-table">
                <thead><tr><th>Most similar dates</th><th>Similarity</th><th>HYG 3 mo later</th><th>6 mo</th><th>12 mo</th><th>PDI 6 mo</th></tr></thead>
                <tbody>{pat.analogs.map((a) => <tr key={a.date}><td>{fmtD(a.date)}</td><td>{a.similarity}</td><td>{pc(a.hyg13)}</td><td>{pc(a.hyg26)}</td><td>{pc(a.hyg52)}</td><td>{a.pdi26 == null ? 'n/a' : pc(a.pdi26)}</td></tr>)}</tbody>
              </table></div>
              <div className="table-scroll"><table className="ai-table">
                <thead><tr><th>Past crisis bottom</th><th>Bottom week</th><th>Similarity today</th></tr></thead>
                <tbody>{pat.episodes.map((e) => <tr key={e.key}><td>{e.name}</td><td>{e.available ? fmtD(e.trough) : '—'}</td><td>{e.similarity ?? '—'}</td></tr>)}</tbody>
              </table></div>
            </div>
            <p className="muted small">Compares {FEATURES.length} indicators ({FEATURES.map((f) => f[1]).join('; ')}), standardized with data known at each date. Similarity is a distance measure (100 = identical), not a probability. HYG returns are price only. PDI began trading in May 2012.</p>
          </>
        )}
      </div>

      {/* Backtest */}
      <div className="panel">
        <h3>Backtest since 2008</h3>
        {!BT ? <p className="muted">{hist ? 'Not enough history.' : 'Waiting for long history…'}</p> : (
          <>
            <p className="small">A long-history version of the reversal logic ({BT_COMPONENTS.map((c) => c[1]).join('; ')}) is replayed week by week using only data published by each week. Rules: <b>exit</b> to cash after two weeks at 35 or below; <b>re-enter</b> after a confirmed reversal signal (65+ for two weeks during stress) or four weeks at 55+.</p>
            <div className="table-scroll"><table className="ai-table">
              <thead><tr><th></th><th>From</th><th>Total return</th><th>Per year</th><th>Worst drop</th><th>Volatility</th></tr></thead>
              <tbody>
                {[['Junk-bond ETF (HYG), buy & hold', BT.summary.hyBH], ['HYG with the rules', BT.summary.hyStrat], ['PDI, buy & hold', BT.summary.pdiBH], ['PDI with the rules', BT.summary.pdiStrat]].map(([l, x]) => x && <tr key={l}><td>{l}</td><td>{fmtD(x.start)}</td><td>{pc(x.total, 0)}</td><td>{pc(x.cagr)}</td><td className="neg">{pc(x.maxDD)}</td><td>{x.vol.toFixed(1)}%</td></tr>)}
              </tbody>
            </table></div>
            <LineChart height={240} format={(x) => `$${(x * 10000).toLocaleString('en-US', { maximumFractionDigits: 0 })}`} ariaLabel="Growth of $10,000"
              series={[
                { name: 'HYG hold', color: '#9aa5b4', data: BT.grid.map((d, i) => [d, BT.curves.hyBH[i]]).filter((r) => r[1] != null) },
                { name: 'HYG rules', color: '#257de0', data: BT.grid.map((d, i) => [d, BT.curves.hyStrat[i]]).filter((r) => r[1] != null) },
                { name: 'PDI hold', color: '#f4a26b', data: BT.grid.map((d, i) => [d, BT.curves.pdiBH[i]]).filter((r) => r[1] != null) },
                { name: 'PDI rules', color: '#f47230', data: BT.grid.map((d, i) => [d, BT.curves.pdiStrat[i]]).filter((r) => r[1] != null) },
              ]} />
            <div className="table-scroll"><table className="ai-table">
              <thead><tr><th>Episode</th><th>Bottom (HYG)</th><th>Fall</th><th>Exit signal</th><th>First reversal signal</th><th>Weeks before bottom</th><th>First signal after bottom</th><th>Worst after signal</th><th>HYG 1 yr after</th><th>PDI 1 yr after</th></tr></thead>
              <tbody>{BT.episodes.map((e) => <tr key={e.key}><td>{e.name}</td><td>{e.available ? fmtD(e.trough) : 'n/a'}</td><td className="neg">{e.available ? pc(e.drawdown, 0) : ''}</td><td>{e.exit ? fmtD(e.exit) : '—'}</td><td>{e.signal ? fmtD(e.signal) : e.available ? <span className="neg">Missed</span> : ''}</td><td>{e.leadWeeks == null ? '—' : e.leadWeeks > 0 ? `${e.leadWeeks} before` : `${-e.leadWeeks} after`}</td><td>{e.afterSignal ? `${fmtD(e.afterSignal)} (+${e.afterLag} wks)` : e.available ? '—' : ''}</td><td>{e.ddAfter == null ? '—' : pc(e.ddAfter)}</td><td>{pc(e.fwd52)}</td><td>{e.pdiFwd52 == null ? (e.signal ? 'PDI not trading' : '—') : pc(e.pdiFwd52)}</td></tr>)}</tbody>
            </table></div>
            <ul className="small ai-bt-notes">
              <li>A signal well before the bottom is an early (often painful) call; the “after bottom” column shows how long the rules took to confirm the turn. {BT.summary.reversalSignals} reversal signals; {BT.summary.falseStarts} were false starts (prices fell another 10%+ within 6 months). {BT.summary.missedBottoms} of the listed bottoms had no reversal signal within 6 months.</li>
              <li>{BT.summary.exits} exit signals; {BT.summary.falseExits} were followed by a 4%+ HYG gain within 3 months (sold too early). Invested {BT.summary.invested.toFixed(0)}% of the time.</li>
              <li>Limits: the stress index and delinquency data are revised after the fact and the backtest sees today’s version; episode bottoms are identified with hindsight only to grade the signals; HYG returns include its distributions; cash earns the fed funds rate. Past results don’t guarantee future ones.</li>
            </ul>
          </>
        )}
      </div>

      {/* Accuracy + integrity + events */}
      <div className="ai-grid2">
        <div className="panel">
          <h3>Agent track record</h3>
          <p className="muted small">How often each agent’s direction matched whether PDI beat cash over the next 60 trading days (about 3 months), checked weekly over the past ~2 years, counting distributions. This is in-sample and covers one credit cycle at most, so it is a rough check, not proof. The full graded record, with benchmarks and held-out tests, is in <a href="#record">Track record</a>.</p>
          <div className="table-scroll"><table className="ai-table"><thead><tr><th>Agent</th><th>Calls</th><th>Right</th><th>Confidence today</th></tr></thead>
            <tbody>{accList.filter((x) => A[x.id]).map((x) => <tr key={x.id}><td>{A[x.id].short}</td><td>{x.calls}</td><td>{x.hitRate == null ? 'too few' : `${Math.round(x.hitRate * 100)}%`}</td><td>{Math.round(A[x.id].confidence * 100)}%</td></tr>)}</tbody>
          </table></div>
        </div>
        <div className="panel">
          <h3>Data integrity</h3>
          <p className="small">Feed generated {data.generatedAt ? new Date(data.generatedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}. Quarterly and monthly data are only used from the date they were published.</p>
          {n.stale.length > 0 && <><b className="small">Stale or missing series</b><ul className="small">{n.stale.map((f) => <li key={f.key}>{f.label}: {f.status}{f.last ? `, last ${fmtD(f.last)}` : ''} ({f.agents.join(', ')})</li>)}</ul></>}
          <b className="small">Not available (never estimated)</b>
          <ul className="small">{n.missing.map((m) => <li key={m}>{m}</li>)}</ul>
          {data.validation?.length > 0 && <><b className="small">Validation</b><ul className="small">{data.validation.map((m) => <li key={m}>{m}</li>)}</ul></>}
        </div>
      </div>

      <div className="panel">
        <h3>Upcoming events</h3>
        <ul className="ai-events">{events.map((e, i) => <li key={i}><span className="ai-ev-date">{fmtD(e.date)}</span><span>{e.name}</span><span className={`chip ${e.status === 'confirmed' ? 'c-good' : 'c-neutral'}`}>{e.status === 'confirmed' ? 'Confirmed' : 'Estimated'}</span></li>)}</ul>
        <p className="muted small">FOMC dates are from the Federal Reserve’s Nov 12, 2026 schedule. Other dates follow the usual timing and should be checked with BLS and PIMCO.</p>
      </div>
    </div>
  );
}

export default function Intelligence(props) {
  return <Gloss>{IntelligenceInner(props)}</Gloss>;
}

function AgentCard(props) {
  return <Gloss>{AgentCardInner(props)}</Gloss>;
}

function ScoreTile(props) {
  return <Gloss>{ScoreTileInner(props)}</Gloss>;
}

function ScaleKey(props) {
  return <Gloss>{ScaleKeyInner(props)}</Gloss>;
}
