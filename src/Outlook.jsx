import React, { useMemo, useState } from 'react';
import { Gloss } from './Jargon.jsx';
import { outlook, OUTLOOK_DEFAULTS } from './engine.js';
import { useWidth } from './Charts.jsx';

const DAY = 864e5;
const toT = (d) => new Date(d + 'T00:00:00Z').getTime();
const fmtD = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const money = (v) => `$${v.toFixed(2)}`;
const pc = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;
const odds = (p) => (p > 0.95 ? 'over 95%' : p < 0.05 ? 'under 5%' : `about ${Math.round(p * 100)}%`);

function FanChart({ history, fan, price, horizons }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const height = 300;
  const pad = { t: 18, r: 64, b: 30, l: 8 };
  const hist = history.slice(-130).map(([d, v]) => ({ t: toT(d), v }));
  const t0 = hist.length ? hist[hist.length - 1].t : Date.now();
  const fut = fan.map((f) => ({ ...f, t: t0 + f.h * 365.25 * DAY }));
  const tMin = hist.length ? hist[0].t : t0, tMax = fut[fut.length - 1].t;
  const vals = [...hist.map((p) => p.v), ...fut.map((f) => f.p10), ...fut.map((f) => f.p90)];
  const vMin = Math.min(...vals), vMax = Math.max(...vals);
  const span = vMax - vMin || 1;
  const step = [0.5, 1, 2, 2.5, 5].find((s) => span / s <= 5) || 5;
  const y0 = Math.floor((vMin - span * 0.04) / step) * step, y1 = Math.ceil((vMax + span * 0.04) / step) * step;
  const ticks = []; for (let v = y0; v <= y1 + 1e-9; v += step) ticks.push(v);
  const xs = (t) => pad.l + ((t - tMin) / (tMax - tMin)) * (width - pad.l - pad.r);
  const ys = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (height - pad.t - pad.b);
  const line = (pts, k) => pts.map((p, i) => `${i ? 'L' : 'M'}${xs(p.t).toFixed(1)},${ys(p[k]).toFixed(1)}`).join('');
  const band = (lo, hi) => `${line(fut, hi)}${fut.slice().reverse().map((p) => `L${xs(p.t).toFixed(1)},${ys(p[lo]).toFixed(1)}`).join('')}Z`;
  const marks = horizons.map((h) => ({ ...h, t: t0 + h.h * 365.25 * DAY }));

  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (x < xs(t0)) { setHover(null); return; }
    let best = fut[0];
    for (const f of fut) if (Math.abs(xs(f.t) - x) < Math.abs(xs(best.t) - x)) best = f;
    setHover(best.h === 0 ? null : best);
  };

  return (
    <div ref={ref} className="chart fan" role="img" aria-label="PDI price history and the statistical range of outcomes over the next 12 months">
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={ys(v)} y2={ys(v)} className="grid" />
            <text x={width - pad.r + 8} y={ys(v) + 4} className="axis">${v.toFixed(step < 1 ? 2 : 0)}</text>
          </g>
        ))}
        <rect x={xs(t0)} y={pad.t} width={width - pad.r - xs(t0)} height={height - pad.t - pad.b} className="future-bg" />
        <path d={band('p10', 'p90')} className="band-80" />
        <path d={band('p25', 'p75')} className="band-50" />
        <path d={line(fut, 'center')} className="center-line" />
        <path d={line(hist, 'v')} fill="none" stroke="#257de0" strokeWidth="2" strokeLinejoin="round" />
        <line x1={xs(t0)} x2={xs(t0)} y1={pad.t} y2={height - pad.b} className="today-line" />
        {xs(marks[0].t) - xs(t0) > 40 && <text x={xs(t0)} y={height - 10} className="axis" textAnchor="middle">Today</text>}
        <text x={pad.l + 2} y={height - 10} className="axis">{new Date(tMin).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}</text>
        {marks.map((m) => (
          <g key={m.key}>
            <line x1={xs(m.t)} x2={xs(m.t)} y1={ys(m.p90) - 4} y2={ys(m.p10) + 4} className="h-mark" />
            <text x={xs(m.t)} y={height - 10} className="axis strong" textAnchor="middle">{m.key}</text>
          </g>
        ))}
        <circle cx={xs(t0)} cy={ys(price)} r="4.5" fill="#257de0" stroke="#fff" strokeWidth="2" />
        {hover && (
          <g>
            <line x1={xs(hover.t)} x2={xs(hover.t)} y1={pad.t} y2={height - pad.b} className="crosshair" />
            <circle cx={xs(hover.t)} cy={ys(hover.center)} r="4" fill="#635bff" stroke="#fff" strokeWidth="2" />
          </g>
        )}
      </svg>
      {hover && (
        <div className="tooltip" style={{ left: Math.min(Math.max(xs(hover.t), 90), width - 160) }}>
          <div className="tt-date">{fmtD(hover.t)} · {Math.round(hover.h * 12)} mo out</div>
          <div className="tt-row"><span>Middle</span><b>{money(hover.center)}</b></div>
          <div className="tt-row"><span>Likely (50%)</span><b>{money(hover.p25)}–{money(hover.p75)}</b></div>
          <div className="tt-row"><span>Wider (80%)</span><b>{money(hover.p10)}–{money(hover.p90)}</b></div>
        </div>
      )}
    </div>
  );
}

function OutlookInner({ s, d, data, opts, onOpts }) {
  const o = { ...OUTLOOK_DEFAULTS, ...(opts || {}) };
  const r = useMemo(() => outlook(s, d, data, o), [s, d, data, opts]);
  const set = (patch) => onOpts({ ...o, ...patch });
  const history = data?.series?.price || [];

  return (
    <div className="panel pad outlook">
      <div className="outlook-legend">
        <span><i className="lg-hist" />Price so far</span>
        <span><i className="lg-center" />Middle estimate</span>
        <span><i className="lg-50" />Likely range (half of outcomes)</span>
        <span><i className="lg-80" />Wider range (8 in 10 outcomes)</span>
      </div>
      {history.length > 30 ? (
        <FanChart history={history} fan={r.fan} price={s.price} horizons={r.horizons} />
      ) : (
        <div className="chart-empty">The outlook chart appears once the price history has loaded.</div>
      )}

      <div className="horizon-grid">
        {r.horizons.map((h) => {
          const chg = (h.center / s.price - 1) * 100;
          return (
            <div className="horizon" key={h.key}>
              <div className="hz-label">In {h.label}</div>
              <div className="hz-center">{money(h.center)} <span className={chg >= 0 ? 'pos' : 'neg'}>{pc(chg)}</span></div>
              <div className="hz-sub">middle estimate</div>
              <div className="hz-range">
                <div><span>Likely range</span><b>{money(h.p25)} – {money(h.p75)}</b></div>
                <div><span>Wider range</span><b>{money(h.p10)} – {money(h.p90)}</b></div>
              </div>
              <div className="hz-odds">
                <div>Chance the price is higher than today: <b>{odds(h.probUp)}</b></div>
                <div>Counting the {Math.round(h.h * 12)} payout{Math.round(h.h * 12) === 1 ? '' : 's'} (${h.payouts.toFixed(2)}): chance you're ahead: <b>{odds(h.probUpTR)}</b></div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="outlook-how">
        <h3 className="panel-title">How this range is built</h3>
        <ul>
          <li><b>Width:</b> PDI's price has swung about <b>{r.volPct.toFixed(1)}%</b> a year recently{r.floored ? ` (measured ${r.autoVol?.toFixed(1)}%, raised to a ${o.volFloor}% minimum so calm stretches don't look too safe)` : ''}. The range widens the further out you look.</li>
          <li><b>Discount:</b> {o.useReversion ? <>today's {d.premium.toFixed(1)}% discount is assumed to drift halfway back toward its recent average of {r.avgPrem.toFixed(1)}% every {o.halfLifeMo} months.</> : 'assumed to stay where it is.'}</li>
          <li><b>Payout vs income:</b> {o.useCoverage ? (s.coverage < 100 ? <>with coverage at {s.coverage}%, the unearned part of the payout trims NAV by about {Math.abs(r.navDriftYr * 100).toFixed(1)}% a year.</> : <>coverage at {s.coverage}% adds about {(r.navDriftYr * 100).toFixed(1)}% a year to NAV.</>) : 'ignored.'}</li>
          <li><b>Not included:</b> any view on where spreads or rates go next. Use the What-if section for that.</li>
        </ul>
        <details className="wi-assume">
          <summary>Change the assumptions</summary>
          <div className="wi-assume-grid">
            <label>Volatility source
              <select value={o.volMode} onChange={(e) => set({ volMode: e.target.value })}>
                <option value="auto">Measured from price history</option>
                <option value="manual">My own number</option>
              </select>
            </label>
            {o.volMode === 'manual' ? (
              <label>Volatility (% a year)<input type="number" step="1" value={o.vol} onChange={(e) => set({ vol: parseFloat(e.target.value) || 0 })} /></label>
            ) : (
              <label>Minimum volatility (%)<input type="number" step="1" value={o.volFloor} onChange={(e) => set({ volFloor: parseFloat(e.target.value) || 0 })} /></label>
            )}
            <label>Discount half-life (months)<input type="number" step="1" min="1" value={o.halfLifeMo} onChange={(e) => set({ halfLifeMo: Math.max(1, parseFloat(e.target.value) || 1) })} /></label>
            <label className="check"><input type="checkbox" checked={o.useReversion} onChange={(e) => set({ useReversion: e.target.checked })} />Discount drifts back to average</label>
            <label className="check"><input type="checkbox" checked={o.useCoverage} onChange={(e) => set({ useCoverage: e.target.checked })} />Coverage affects NAV</label>
          </div>
        </details>
      </div>

      <p className="callout neutral outlook-warn">
        <b>This is a range, not a prediction.</b> It shows how far PDI's price could plausibly travel if markets behave
        roughly like they have recently. Real markets have sudden drops that ranges like this understate: in March 2020
        PDI's price fell by around half within weeks. A distribution cut, a leverage reduction or a credit event could
        push the price well outside the range. Not financial advice.
      </p>
    </div>
  );
}

export default function Outlook(props) {
  return <Gloss>{OutlookInner(props)}</Gloss>;
}
