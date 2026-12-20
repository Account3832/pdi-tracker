import React, { useEffect, useState } from 'react';
import { verifyLedger, CALL_RULES, HORIZONS } from './agents/evaluate.js';
import { Gloss, Defs } from './Jargon.jsx';
import { LineChart } from './Charts.jsx';
import { ALL_AGENTS } from './agents/cio.js';
const NAMES = Object.fromEntries(ALL_AGENTS.map((a) => [a.id, a.name]));

// ---------------------------------------------------------------------------
// Track record: the public, permanent record of every daily call, how it turned
// out, and how the method has done in tests it could not have been tuned on.
// ---------------------------------------------------------------------------
const P = (x, d = 0) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const N = (x, d = 1, suf = '') => (x == null || !isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(d)}${suf}`);
const fmtD = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
const CALL_LABEL = { constructive: 'Constructive', bearish: 'Cautious', neutral: 'Neutral' };
const RES = { right: ['✓', 'good'], wrong: ['✗', 'bad'], pending: ['…', 'neutral'], 'not graded': ['–', 'neutral'] };

function Result({ r }) {
  if (!r) return <span className="muted">…</span>;
  const main = r.result !== 'not graded' ? r.result : r.leanResult;
  const [sym, tone] = RES[main] || RES.pending;
  return <span className={`chip c-${tone}`} title={r.excess != null ? `PDI ${N(r.pdi, 1, '%')} vs cash ${N(r.cash, 1, '%')}` : 'Not enough time has passed'}>{sym}{r.excess != null ? ` ${N(r.excess, 1, '%')}` : ''}</span>;
}

function PerfTable({ table }) {
  if (!table) return null;
  return (
    <>
      <h4 className="dq-sub">{table.label} · {fmtD(table.from)} to {fmtD(table.to)}</h4>
      <div className="table-scroll">
        <table className="ai-table">
          <thead><tr><th>Approach</th><th>Per year</th><th>Worst drop</th><th>Risk-adjusted (Sharpe)</th><th>Time invested</th><th>Trades</th></tr></thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.name} className={/Agents/.test(r.name) ? 'hl' : ''}>
                <td>{r.name}</td><td>{N(r.cagr, 1, '%')}</td><td>{r.maxDD != null ? `${r.maxDD.toFixed(0)}%` : '—'}</td><td>{r.sharpe != null ? r.sharpe.toFixed(2) : '—'}</td><td>{P(r.invested)}</td><td>{r.switches}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RecordInner({ ev, chain, names }) {
  if (ev === undefined) return <p className="note">Loading the track record…</p>;
  if (!ev) return <p className="note">The track record appears after the first scheduled update on GitHub. It is built from live data, never from sample data.</p>;
  const ledger = ev.ledger?.graded || [];
  const rp = ev.replay, lh = ev.longHistory;
  const h60 = rp?.byHorizon?.find((x) => x.horizon === 60);
  const gradedLedger = ledger.filter((e) => e.results?.[60]?.leanResult && !['pending', 'not graded'].includes(e.results[60].leanResult));
  const ledgerHits = gradedLedger.filter((e) => e.results[60].leanResult === 'right').length;
  const curve = lh?.curve;
  return (
    <>
      <div className="panel pad">
        <h3 className="panel-title">Where the record stands</h3>
        <div className="rec-tiles">
          <div className="rec-tile"><span>Calls recorded live</span><b>{ledger.length}</b><small>since {fmtD(ledger[0]?.date)}</small></div>
          <div className="rec-tile"><span>Live calls graded at 60 days</span><b>{gradedLedger.length ? `${ledgerHits} of ${gradedLedger.length}` : 'None yet'}</b><small>{gradedLedger.length ? 'lean matched PDI vs cash' : 'first grades arrive about 3 months after the first call'}</small></div>
          <div className="rec-tile"><span>Ledger integrity</span><b className={chain?.ok === false ? 'neg' : 'pos'}>{chain == null ? 'Checking…' : chain.ok ? 'Intact' : 'Broken'}</b><small>{chain?.ok ? `all ${chain.count} entries check out` : chain?.reason || 'verified in your browser'}</small></div>
          <div className="rec-tile"><span>Model version</span><b>{ev.modelVersion}</b><small>results are only compared within a version</small></div>
        </div>
        <div className="plain-box"><span>In plain English</span><p>The live record is the only proof that counts, and it is just starting. Everything further down is a test on past data: useful for spotting a broken method, but it can flatter results because the method was built knowing what happened. Until the live record is long enough, treat the scores as research, not as a proven forecast.</p></div>
      </div>

      <div className="panel pad">
        <h3 className="panel-title">What exactly is being predicted</h3>
        <ul className="rec-rules">
          <li><b>Constructive call:</b> {CALL_RULES.constructive}. Right if PDI beats cash afterwards.</li>
          <li><b>Cautious call:</b> {CALL_RULES.bearish}. Right if PDI trails cash afterwards.</li>
          <li><b>Neutral:</b> {CALL_RULES.neutral}. Recorded, not graded.</li>
          <li><b>Daily lean:</b> {CALL_RULES.lean}</li>
          <li><b>Grading:</b> {CALL_RULES.grading}</li>
        </ul>
        <Defs texts={['total return', 'SOFR', 'distribution']} />
      </div>

      <div className="panel pad">
        <h3 className="panel-title">The prediction ledger</h3>
        <p className="intro">One entry per market day, written automatically before the outcome is known. Each entry contains a fingerprint (a SHA-256 hash) of the one before it, so changing or deleting any past entry breaks every fingerprint after it. Your browser re-checks the whole chain each time this page loads. The full file lives on the project’s public <code>data</code> branch, where every change is also in the git history.</p>
        <div className="table-scroll">
          <table className="ai-table">
            <thead><tr><th>Date</th><th>Call</th><th>Credit Health</th><th>Reversal</th><th>Price</th>{HORIZONS.map((h) => <th key={h}>After {h} days</th>)}<th>Fingerprint</th></tr></thead>
            <tbody>
              {ledger.slice().reverse().slice(0, 40).map((e) => (
                <tr key={e.date}>
                  <td>{fmtD(e.date)}</td>
                  <td>{CALL_LABEL[e.call]}{e.lean ? <span className="muted"> · leans {e.lean > 0 ? 'up' : 'down'}</span> : null}</td>
                  <td>{e.health}</td><td>{e.reversal}</td><td>{e.priceAtCall != null ? `$${e.priceAtCall.toFixed(2)}` : '—'}</td>
                  {HORIZONS.map((h) => <td key={h}><Result r={e.results?.[h]} /></td>)}
                  <td><code className="hash" title={e.hash}>{e.hash?.slice(0, 10)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ledger.length > 40 && <p className="muted small">Showing the latest 40 of {ledger.length}. Download the full ledger: <a href="./ledger.json">ledger.json</a>.</p>}
      </div>

      {rp && (
        <div className="panel pad">
          <h3 className="panel-title">Replay of the agents over the last {Math.round(rp.weeks / 52 * 10) / 10} years (in-sample)</h3>
          <p className="intro">The agents were re-run every week from {fmtD(rp.from)}, each time seeing only data published by that date, and then graded on what PDI did next. This period overlaps the one used to design the agents, so it is a sanity check, not proof.</p>
          <div className="table-scroll">
            <table className="ai-table">
              <thead><tr><th>Horizon</th><th>Weeks</th><th>Lean right</th><th>PDI beat cash anyway</th><th>Calls graded</th><th>Calls right</th><th>Constructive right (precision)</th><th>False alarms</th><th>Avg after constructive</th><th>Avg after cautious</th></tr></thead>
              <tbody>
                {rp.byHorizon.map((r) => (
                  <tr key={r.horizon}>
                    <td>{r.horizon} days</td><td>{r.n}</td><td><b>{P(r.leanAccuracy)}</b></td><td>{P(r.baseRate)}</td><td>{r.graded}</td><td>{P(r.accuracy)}</td><td>{P(r.precision)}</td><td>{P(r.falsePositive)}</td><td>{N(r.avgAfterCons, 1, '%')}</td><td>{N(r.avgAfterBear, 1, '%')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="plain-box"><span>How to read this</span><p>compare “Lean right” with “PDI beat cash anyway”. If PDI beat cash in {P(h60?.baseRate)} of 60-day periods, a method that always says “up” would score {P(h60?.baseRate)}. The agents only add value if they beat that number, or if they are right when it matters (the cautious calls before big falls).</p></div>
          <h4 className="dq-sub">Calibration: do higher Reversal scores really come before better results?</h4>
          <div className="table-scroll">
            <table className="ai-table">
              <thead><tr><th>Reversal score</th><th>Weeks</th><th>PDI beat cash over 60 days</th><th>Average lead over cash</th></tr></thead>
              <tbody>{rp.calibration.map((c) => <tr key={c.range}><td>{c.range}</td><td>{c.n}</td><td>{P(c.beatCash)}</td><td>{N(c.avgExcess, 1, '%')}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="muted small">If the scores are well calibrated, the bottom rows should show better results than the top rows. Empty rows mean the score never reached that range in this period.</p>
        </div>
      )}

      {lh && (
        <div className="panel pad">
          <h3 className="panel-title">Walk-forward and held-out tests since 2008</h3>
          <p className="intro">The long-history version of the rules (built only from series that go back to 2006) was tested two ways. <b>Walk-forward:</b> each year, the rule settings were chosen using only earlier years, and then applied to the next year. <b>Held-out:</b> settings were frozen using data before {fmtD(lh.holdoutFrom)} and then run on everything after, which they never saw. Settings were chosen on the junk-bond fund HYG, not on PDI, so PDI results are also an out-of-sample check. Every switch in or out costs 0.10%. Money out of PDI earns the cash rate.</p>
          <PerfTable table={lh.holdout} />
          <PerfTable table={lh.pdiFullPeriod} />
          {curve?.dates?.length > 10 && (
            <>
              <h4 className="dq-sub">Growth of $1 in PDI: buy and hold vs the walk-forward rules</h4>
              <LineChart height={200} format={(v) => `$${v.toFixed(2)}`} ariaLabel="Growth of one dollar, buy and hold versus rules"
                series={[{ name: 'Buy and hold', color: '#9aa4b2', data: curve.dates.map((t, i) => [t, curve.hold[i]]) }, { name: 'Walk-forward rules', color: '#2a6df4', data: curve.dates.map((t, i) => [t, curve.wf[i]]) }]} />
            </>
          )}
          <div className="plain-box"><span>In plain English</span><p>the rules mostly earn their keep by stepping aside during big credit sell-offs, which cuts the worst drop. In calm years they usually lag simply holding PDI, because they sometimes sit in cash while PDI keeps paying. A simple trend rule is included because a fancy method that cannot beat it is not worth the complexity.</p></div>
          <Defs texts={['Sharpe', 'drawdown', 'walk-forward', 'HYG']} />
        </div>
      )}

      <div className="panel pad">
        <h3 className="panel-title">Does each agent help? (ablation)</h3>
        <p className="intro">Each agent was removed in turn and the replay re-run. A positive number means the lean was right more often <i>with</i> the agent than without it. Agents that make things worse are flagged by the Referee agent, and their votes count for less.</p>
        <div className="table-scroll">
          <table className="ai-table">
            <thead><tr><th>Agent</th><th>Lean right with it</th><th>Without it</th><th>Effect</th><th>Its own direction right (60 days)</th></tr></thead>
            <tbody>
              {(ev.ablation || []).slice().sort((a, b) => (b.effect ?? -9) - (a.effect ?? -9)).map((a) => {
                const rec = ev.agentRecords?.find((x) => x.id === a.id);
                return (
                  <tr key={a.id}>
                    <td>{names?.[a.id] || a.id}</td><td>{P(a.leanWith)}</td><td>{P(a.leanWithout)}</td>
                    <td><span className={`chip c-${a.effect == null || Math.abs(a.effect) < 0.01 ? 'neutral' : a.effect > 0 ? 'good' : 'bad'}`}>{a.effect == null ? '—' : `${a.effect > 0 ? '+' : ''}${(a.effect * 100).toFixed(1)} pts`}</span></td>
                    <td>{rec?.calls ? `${P(rec.hitRate)} of ${rec.calls}` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {ev.componentAblation?.length > 0 && (
          <>
            <h4 className="dq-sub">Long-history rule pieces (since 2008)</h4>
            <div className="table-scroll">
              <table className="ai-table">
                <thead><tr><th>Piece</th><th>Sharpe with it</th><th>Without it</th><th>Effect</th></tr></thead>
                <tbody>{ev.componentAblation.map((c) => <tr key={c.key}><td>{c.name}</td><td>{c.sharpeWith?.toFixed(2)}</td><td>{c.sharpeWithout?.toFixed(2)}</td><td><span className={`chip c-${Math.abs(c.effect) < 0.02 ? 'neutral' : c.effect > 0 ? 'good' : 'bad'}`}>{c.effect > 0 ? '+' : ''}{c.effect?.toFixed(2)}</span></td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="panel pad">
        <h3 className="panel-title">Known limits</h3>
        <ul className="rec-rules">
          <li>The detailed junk-bond data (spreads by rating) only goes back 3 years in the free source, so the full agent system can only be replayed over that window. Longer tests use simpler stand-ins.</li>
          <li>Weekly replays overlap (each 60-day window shares most days with the next), so {rp?.weeks || 'the'} weeks are far fewer independent tests than they look.</li>
          <li>Hand-entered PIMCO figures (coverage, leverage, return of capital) are only as fresh as the latest report.</li>
          <li>PDI has had very few true credit crises since it launched in 2012, so any accuracy figure rests on a handful of important episodes.</li>
          <li>On Dec 20, 2026 the rules’ trend piece was switched to PDI’s 40-week average, after that simple rule beat the agents in the held-out test. With it, the rules improved in both periods (held-out 2020–26: +1.8% to +5.6% a year walk-forward; 2012–26: +7.6% to +9.0%). Because the change was made after seeing those results, the held-out period is no longer fully unseen for this piece; only the live record from that date is a clean test.</li>
          <li>Past results, even honest out-of-sample ones, do not guarantee future results.</li>
        </ul>
      </div>
    </>
  );
}

export default function Record({ names = NAMES }) {
  const [ev, setEv] = useState(undefined);
  const [chain, setChain] = useState(null);
  useEffect(() => {
    fetch('./evaluation.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setEv).catch(() => setEv(null));
    fetch('./ledger.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : [])).then((l) => verifyLedger(l)).then(setChain).catch(() => setChain({ ok: false, reason: 'ledger file missing' }));
  }, []);
  return <Gloss>{RecordInner({ ev, chain, names })}</Gloss>;
}
