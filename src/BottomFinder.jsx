import React, { useEffect, useMemo, useState } from 'react';
import { makeStore } from './agents/store.js';
import { bottomFinder, BOTTOM_RULE, STAGES } from './agents/bottom.js';
import { Gloss, Defs } from './Jargon.jsx';

const fmtD = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
const N = (x, d = 1) => (x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(d)}%`);

function Inner({ B }) {
  if (B === undefined) return <p className="note">Loading the long price history…</p>;
  if (!B) return <p className="note">The bottom finder needs the long price history, which appears after the first scheduled update.</p>;
  const s = B.summary;
  const state = B.active ? 'on' : B.count === 2 ? 'close' : 'off';
  const P = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
  return (
    <>
      <div className="bf-gauge" role="list" aria-label="Bottom and reversal stage">
        {STAGES.map((st, k) => (
          <div key={st.name} role="listitem" className={`bf-stage s${k} ${B.stage === k ? 'now' : ''} ${B.stage > k ? 'past' : ''}`}>
            <span className="bf-stage-n">{k === 0 ? '·' : k}</span>
            <b>{st.short}</b>
            {B.stage === k && <em>You are here · since {fmtD(B.stageSince)}</em>}
          </div>
        ))}
      </div>
      <p className="bf-stage-plain"><b>{B.stageName}:</b> {STAGES[B.stage]?.plain} PDI is {Math.abs(B.drawdown).toFixed(0)}% below its 1-year high{B.ma40 ? `, and ${B.aboveTrend ? 'above' : 'below'} its 40-week average ($${B.price?.toFixed(2)} vs $${B.ma40.toFixed(2)})` : ''}.</p>
      <div className="bf-rule"><span>The rule</span><b>3 or more of the 4 signs within 4 weeks = BOTTOM SIGNAL</b><span>Then: price back above its 40-week average = REVERSAL CONFIRMED</span></div>
      <div className={`bf-head bf-${state}`}>
        <div className="bf-count"><b>{B.count}</b><span>of 4 signs</span></div>
        <div>
          <div className="bf-title">{B.active ? 'BOTTOM SIGNAL: ON (3 or more of 4 signs)' : B.firedRecently ? `Bottom signal fired on ${fmtD(B.lastSignal)}` : `No bottom signal yet: ${B.count} of 4 signs, ${3 - B.count} more needed`}</div>
          <p className="bf-sub">The signal turns on when at least 3 of these 4 signs appear within the same 4 weeks. Last signal: {fmtD(B.lastSignal)}. Checked weekly, as of {fmtD(B.asOf)}.</p>
        </div>
      </div>
      <ul className="bf-signs">
        {B.today.map((x) => (
          <li key={x.key} className={x.recent ? 'yes' : 'no'}>
            <span className="bf-mark">{x.recent ? '✓' : '·'}</span>
            <div><b>{x.label}</b>{x.recent && !x.on ? <span className="muted"> (seen {fmtD(x.recent)})</span> : null}<p>{x.explain}</p></div>
          </li>
        ))}
      </ul>

      <h4 className="dq-sub">What happened next, by stage (PDI since 2012)</h4>
      <div className="table-scroll">
        <table className="ai-table">
          <thead><tr><th>Stage</th><th>Weeks in this stage</th><th>PDI higher 6 months later</th><th>Average 6-month total return</th></tr></thead>
          <tbody>{B.stageStats.map((st, k) => (
            <tr key={st.name} className={B.stage === k ? 'hl' : ''}><td>{st.name}</td><td>{st.weeks}</td><td>{P(st.upShare)}</td><td>{N(st.avg26)}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <p className="muted small">Weeks overlap (each 6-month window shares most of its days with the next), so there are far fewer independent cases than the week counts suggest. “Falling” has few weeks because the bottom signs usually start appearing soon after a fall begins.</p>

      <h4 className="dq-sub">How it did on PDI’s past bottoms</h4>
      <div className="rec-tiles">
        <div className="rec-tile"><span>Bottoms caught</span><b>{s.caught} of {s.bottoms}</b><small>signal within 8 weeks before to 13 weeks after the low</small></div>
        <div className="rec-tile"><span>False alarms</span><b>{s.falseStarts}</b><small>signal, then PDI fell another 10%+ within 6 months</small></div>
        <div className="rec-tile"><span>Signals since 2012</span><b>{s.signals}</b><small>about one every {Math.round(14 / Math.max(1, s.signals) * 10) / 10} years</small></div>
        <div className="rec-tile"><span>Average 6 months later</span><b>{N(s.avg26)}</b><small>PDI total return after a signal</small></div>
      </div>
      <div className="ai-grid2">
        <div className="table-scroll">
          <table className="ai-table">
            <thead><tr><th>PDI bottom</th><th>Fall</th><th>Signal</th><th>Bought above the low by</th></tr></thead>
            <tbody>{B.bottoms.map((b) => (
              <tr key={b.date}><td>{fmtD(b.date)}</td><td>{b.fall.toFixed(0)}%</td>
                <td>{b.caught ? <span className="chip c-good">{b.lagWeeks === 0 ? 'same week' : b.lagWeeks > 0 ? `${b.lagWeeks} wk after` : `${-b.lagWeeks} wk before`}</span> : <span className="chip c-bad">Missed</span>}</td>
                <td>{b.caught ? N(b.abovelow) : '—'}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="table-scroll">
          <table className="ai-table">
            <thead><tr><th>Signal date</th><th>3 months later</th><th>6 months later</th><th>Worst dip in next 6 months</th></tr></thead>
            <tbody>{B.signals.slice().reverse().map((x) => (
              <tr key={x.date}><td>{fmtD(x.date)}</td><td>{N(x.after13)}</td><td>{N(x.after26)}</td><td className={x.falseStart ? 'neg' : ''}>{N(x.worstNext6m)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <div className="plain-box"><span>In plain English</span><p>This rule doesn’t pick the exact bottom. It waits for several independent signs that the panic is passing, so it usually buys a few weeks after the low and a bit above it. In exchange it has rarely fired in the middle of a fall. It misses some bottoms entirely, especially slow ones without a spike in fear. Treat a signal as “the odds have improved”, not “the bottom is in”.</p></div>
      <p className="muted small">
        How it was tested: the settings were chosen on the junk-bond fund HYG using 2007–2019 only, then checked on HYG 2020–2026 ({BOTTOM_RULE.tested.holdoutHyg.split(': ')[1]}) and on PDI, neither of which was used to choose them. {BOTTOM_RULE.tested.robustness}. Bottoms in the tables are identified with hindsight purely for grading; the signal itself only uses data available each week. Only about 17 bottoms exist in this history, so treat the record as encouraging, not proven. Past results do not guarantee future results.
      </p>
      <Defs texts={['Baa spread', 'VIX', 'St. Louis Fed stress', 'total return', 'HYG']} />
    </>
  );
}

export default function BottomFinder() {
  const [hist, setHist] = useState(undefined);
  useEffect(() => {
    fetch('./history.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setHist).catch(() => setHist(null));
  }, []);
  const B = useMemo(() => (hist === undefined ? undefined : hist ? bottomFinder(makeStore({ series: {} }, {}, hist).H) : null), [hist]);
  return <div className="panel pad bf"><h3 className="panel-title">Bottom & reversal gauge (tested rule)</h3><Gloss>{Inner({ B })}</Gloss></div>;
}
