import React, { useMemo, useState } from 'react';
import { Gloss, Defs } from './Jargon.jsx';
import { quantModel, FACTORS, STYLES } from './quant.js';
import { LineChart, useWidth } from './Charts.jsx';

const fmtD = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const pc = (v, dp = 1) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(dp)}%`;

function ExposureChart({ history }) {
  const [ref, width] = useWidth();
  const [hi, setHi] = useState(null);
  const height = 150, pad = { t: 8, r: 44, b: 24, l: 6 };
  if (!history.length) return <div ref={ref} />;
  const t0 = history[0].t, t1 = history[history.length - 1].t;
  const xs = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (width - pad.l - pad.r);
  const ys = (v) => pad.t + (1 - v / 100) * (height - pad.t - pad.b);
  let d = '';
  history.forEach((p, i) => { d += i ? `H${xs(p.t).toFixed(1)}V${ys(p.e).toFixed(1)}` : `M${xs(p.t).toFixed(1)},${ys(p.e).toFixed(1)}`; });
  const area = `${d}V${ys(0)}H${xs(t0)}Z`;
  const years = [];
  for (let y = new Date(t0).getUTCFullYear() + 1; Date.UTC(y, 0, 1) <= t1; y++) years.push(Date.UTC(y, 0, 1));
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left;
    let b = 0;
    for (let i = 1; i < history.length; i++) if (Math.abs(xs(history[i].t) - x) < Math.abs(xs(history[b].t) - x)) b = i;
    setHi(b);
  };
  const h = hi != null ? history[hi] : null;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHi(null)} role="img" aria-label="Model exposure over time">
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}><line x1={pad.l} x2={width - pad.r} y1={ys(v)} y2={ys(v)} className="grid" /><text x={width - pad.r + 6} y={ys(v) + 4} className="axis">{v}%</text></g>
        ))}
        {years.map((t) => <text key={t} x={xs(t)} y={height - 6} className="axis" textAnchor="middle">{new Date(t).getUTCFullYear()}</text>)}
        <path d={area} fill="rgba(99,91,255,0.16)" />
        <path d={d} fill="none" stroke="#635bff" strokeWidth="2" />
        {h && <line x1={xs(h.t)} x2={xs(h.t)} y1={pad.t} y2={height - pad.b} className="crosshair" />}
      </svg>
      {h && (
        <div className="tooltip" style={{ left: Math.min(Math.max(xs(h.t), 80), width - 120) }}>
          <div className="tt-date">{fmtD(h.d)}</div>
          <div className="tt-row"><span>Model exposure</span><b>{h.e}%</b></div>
        </div>
      )}
    </div>
  );
}

function Bar({ v }) {
  const w = Math.abs(v) * 50;
  return (
    <div className="fbar">
      <div className="fbar-mid" />
      <div className={`fbar-fill ${v >= 0 ? 'pos' : 'neg'}`} style={v >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} />
    </div>
  );
}

function QuantInner({ data, style, onStyle }) {
  const models = useMemo(() => (data ? { value: quantModel(data, { style: 'value' }), trend: quantModel(data, { style: 'trend' }) } : null), [data]);
  const st = style === 'trend' ? 'trend' : 'value';
  const q = models?.[st];
  if (!q) return <div className="panel pad"><div className="chart-empty">The model needs at least a year of daily price history. It appears once the 5-year data feed has loaded.</div></div>;

  const other = models[st === 'value' ? 'trend' : 'value'];
  const agree = Math.abs(q.exposure - other.exposure) <= 25;
  const ch = q.exposure - (q.prevMonth ?? q.exposure);
  const action = q.exposure > (q.prevWeek ?? q.exposure) ? 'add' : q.exposure < (q.prevWeek ?? q.exposure) ? 'trim' : 'hold';
  const actionText = { add: 'Stepped up this week', trim: 'Stepped down this week', hold: 'No change this week' }[action];
  const b = q.backtest;
  const rows = [
    ['Total return', pc(b.statsModel.total), pc(b.statsHold.total)],
    ['Per year', pc(b.statsModel.cagr), pc(b.statsHold.cagr)],
    ['Worst drop from a peak', pc(b.statsModel.mdd), pc(b.statsHold.mdd)],
    ['Volatility (a year)', `${b.statsModel.vol.toFixed(1)}%`, `${b.statsHold.vol.toFixed(1)}%`],
    ['Return per unit of risk', b.statsModel.ratio.toFixed(2), b.statsHold.ratio.toFixed(2)],
    ['Average invested', `${b.avgInvested.toFixed(0)}%`, '100%'],
    ['Position changes', String(b.trades), '0'],
  ];
  const growth = [
    { name: 'Model', color: '#635bff', data: b.model.map(([d, v]) => [d, v * 10000]) },
    { name: 'Hold PDI', color: '#257de0', data: b.hold.map(([d, v]) => [d, v * 10000]) },
  ];
  const fkeys = Object.keys(STYLES[st].weights);

  return (
    <div className="quant">
      <div className="style-switch" role="tablist">
        {['value', 'trend'].map((k) => (
          <button key={k} role="tab" aria-selected={st === k} className={st === k ? 'on' : ''} onClick={() => onStyle(k)}>
            <b>{STYLES[k].name}</b>
            <span>{models[k].exposure}% now</span>
          </button>
        ))}
      </div>
      <p className="muted small inspired">{STYLES[st].inspired}. It applies their stated principles as rules; it does not copy any firm’s actual trades.</p>

      <div className="quant-top">
        <div className="panel pad q-exposure">
          <div className="eyebrow">Model exposure · as of {fmtD(q.asOf)}</div>
          <div className="q-big">{q.exposure}%<span> of your maximum position</span></div>
          <div className="q-steps">
            {[0, 25, 50, 75, 100].map((v) => <span key={v} className={v <= q.exposure && q.exposure > 0 ? 'on' : ''}>{v}%</span>)}
          </div>
          <div className={`q-action ${action}`}>{actionText}{q.lastChange ? ` · last change ${fmtD(q.lastChange.date)} (${q.lastChange.from}% → ${q.lastChange.to}%)` : ''}</div>
          <div className="q-deltas">
            <div><span>1 month ago</span><b>{q.prevMonth}%</b></div>
            <div><span>Change</span><b className={ch > 0 ? 'pos' : ch < 0 ? 'neg' : ''}>{ch > 0 ? '+' : ''}{ch} pts</b></div>
            <div><span>Other playbook</span><b>{other.exposure}%</b></div>
          </div>
          <p className={`callout ${agree ? 'good' : 'neutral'} small`}>
            {agree
              ? `Both playbooks roughly agree (${models.value.exposure}% value, ${models.trend.exposure}% trend). Agreement makes a signal more trustworthy.`
              : `The playbooks disagree (${models.value.exposure}% value vs ${models.trend.exposure}% trend). Value investors see opportunity where trend followers still see risk. Disagreement is a reason for smaller steps.`}
          </p>
        </div>

        <div className="panel pad q-sizing">
          <h3 className="panel-title">How today’s size is worked out</h3>
          <ol className="waterfall">
            <li><span>1. The factors combined say</span><b>{q.sizing.signalExp.toFixed(0)}%</b></li>
            <li><span>2. Volatility targeting: PDI is swinging {q.vol.toFixed(0)}% a year vs a {q.opts.targetVol}% target, so size × {q.sizing.volScale.toFixed(2)}</span><b>{(q.sizing.signalExp * q.sizing.volScale).toFixed(0)}%</b></li>
            <li><span>3. Safety rules: {q.sizing.rule || 'none triggered'}</span><b>{q.rawExposure.toFixed(0)}%</b></li>
            <li className="final"><span>4. Rounded to the nearest 25%, with a buffer so small wiggles don’t trigger changes</span><b>{q.exposure}%</b></li>
          </ol>
          <h3 className="panel-title" style={{ marginTop: 18 }}>The playbook’s rules</h3>
          <ul className="rules">{STYLES[st].rules.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      </div>

      <div className="panel pad">
        <h3 className="panel-title">Factor readings today</h3>
        <p className="intro">Each factor scores from −1 (says reduce) to +1 (says add). The weights show how much each counts in this playbook.</p>
        <ul className="factors">
          {fkeys.map((k) => {
            const v = q.factors[k];
            return (
              <li key={k}>
                <div className="f-head"><b>{FACTORS[k].name}</b><span className="f-w">weight {Math.round(STYLES[st].weights[k] * 100)}%</span><span className={`f-v ${v == null ? '' : v > 0.1 ? 'pos' : v < -0.1 ? 'neg' : ''}`}>{v == null ? 'no data' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`}</span></div>
                {v != null && <Bar v={v} />}
                <div className="f-plain">{FACTORS[k].plain}</div>
              </li>
            );
          })}
          <li className="f-total" data-nogloss="1"><Defs texts={fkeys.map((k) => FACTORS[k].name + ' ' + FACTORS[k].plain).concat(STYLES[st].rules)} /></li>
          <li className="f-total"><div className="f-head"><b>Combined score</b><span className="f-w" /><span className={`f-v ${q.factors.composite > 0 ? 'pos' : 'neg'}`}>{q.factors.composite > 0 ? '+' : ''}{q.factors.composite.toFixed(2)}</span></div><Bar v={q.factors.composite} /></li>
        </ul>
      </div>

      <div className="panel pad">
        <h3 className="panel-title">What the rules would have done</h3>
        <p className="intro">The model’s exposure each day since {fmtD(b.from)}, and what $10,000 would have become following it versus simply holding PDI. Payouts are reinvested{b.hasDivs ? '' : ' (payout data missing, so returns are price only)'}; money not in PDI earns the SOFR cash rate.</p>
        <ExposureChart history={q.history} />
        <div className="legend" style={{ margin: '14px 0 4px' }}>
          <span><i style={{ background: '#635bff' }} />Following the model</span>
          <span><i style={{ background: '#257de0' }} />Holding PDI the whole time</span>
        </div>
        <LineChart series={growth} height={240} format={(v) => `$${Math.round(v).toLocaleString()}`} ariaLabel="Growth of $10,000: model vs holding PDI" />
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table>
            <thead><tr><th></th><th>Following the model</th><th>Holding PDI</th></tr></thead>
            <tbody>{rows.map(([k, a, h]) => <tr key={k}><td>{k}</td><td><b>{a}</b></td><td>{h}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="muted small">
          Read this with care: the test covers only a few years, it was not optimised but it was designed with hindsight about how these
          factors behave, and it ignores taxes, trading costs and the bid–ask spread. Rules that worked in one period often do worse in the next.
          The main thing a model like this tends to offer is smaller drops, not higher returns.
        </p>
      </div>

      <p className="callout neutral turn-warn">
        <b>Educational model, not advice.</b> “Exposure” means a share of whatever maximum position <i>you</i> decide is right for
        your situation. The model doesn’t know your finances, taxes or other holdings, and I’m not a licensed financial advisor.
        Use it as one input, alongside the Turnaround score and your own judgement.
      </p>
    </div>
  );
}

export default function Quant(props) {
  return <Gloss>{QuantInner(props)}</Gloss>;
}
