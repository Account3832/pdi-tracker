import React, { useMemo, useState } from 'react';
import { Gloss, Defs } from './Jargon.jsx';
import { turnaround, GROUPS, zoneOf } from './turnaround.js';
import { whatIf, WHATIF_DEFAULTS, WHATIF_PRESETS } from './engine.js';
import { useWidth } from './Charts.jsx';

const ZONES = [
  { from: 0, to: 30, key: 'z1', label: 'Worsening' },
  { from: 30, to: 45, key: 'z2', label: 'Weak' },
  { from: 45, to: 55, key: 'z3', label: 'Balanced' },
  { from: 55, to: 70, key: 'z4', label: 'Turn building' },
  { from: 70, to: 100, key: 'z5', label: 'Improving' },
];
const ZC = { z1: '#d92d4b', z2: '#f08c00', z3: '#9aa5b4', z4: '#2fa37a', z5: '#0b8a5f' };
const fmtD = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function Gauge({ score }) {
  const w = 240, h = 140, cx = 120, cy = 124, r = 100;
  const ang = (v) => Math.PI * (1 - v / 100);
  const pt = (v, rr = r) => [cx + rr * Math.cos(ang(v)), cy - rr * Math.sin(ang(v))];
  const arc = (a, b) => {
    const [x1, y1] = pt(a), [x2, y2] = pt(b);
    return `M${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2}`;
  };
  const [nx, ny] = pt(score ?? 50, r - 22);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="gauge" role="img" aria-label={`Turnaround score ${score} out of 100`}>
      {ZONES.map((z) => (
        <path key={z.key} d={arc(z.from + 0.6, z.to - 0.6)} stroke={ZC[z.key]} strokeWidth="16" fill="none" strokeLinecap="butt" opacity="0.9" />
      ))}
      <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="var(--ink)" strokeWidth="3" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="7" fill="var(--ink)" />
      <text x="14" y={h - 2} className="g-end">0</text>
      <text x={w - 14} y={h - 2} className="g-end" textAnchor="end">100</text>
    </svg>
  );
}

function HistoryChart({ history }) {
  const [ref, width] = useWidth();
  const [hi, setHi] = useState(null);
  const height = 220, pad = { t: 10, r: 44, b: 26, l: 6 };
  if (!history.length) return <div ref={ref} className="chart-empty">History appears once data has loaded.</div>;
  const t0 = history[0].t, t1 = history[history.length - 1].t;
  const xs = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (width - pad.l - pad.r);
  const ys = (v) => pad.t + (1 - v / 100) * (height - pad.t - pad.b);
  const path = history.map((p, i) => `${i ? 'L' : 'M'}${xs(p.t).toFixed(1)},${ys(p.score).toFixed(1)}`).join('');
  const months = [];
  const d0 = new Date(t0);
  for (let d = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 1)); d.getTime() <= t1; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.getTime());
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left;
    let b = 0;
    for (let i = 1; i < history.length; i++) if (Math.abs(xs(history[i].t) - x) < Math.abs(xs(history[b].t) - x)) b = i;
    setHi(b);
  };
  const h = hi != null ? history[hi] : null;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHi(null)} role="img" aria-label="Turnaround score, daily history">
        {ZONES.map((z) => (
          <rect key={z.key} x={pad.l} width={width - pad.l - pad.r} y={ys(z.to)} height={ys(z.from) - ys(z.to)} fill={ZC[z.key]} opacity="0.07" />
        ))}
        {[0, 30, 45, 55, 70, 100].map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={ys(v)} y2={ys(v)} className="grid" />
            <text x={width - pad.r + 6} y={ys(v) + 4} className="axis">{v}</text>
          </g>
        ))}
        {months.map((t) => <text key={t} x={xs(t)} y={height - 8} className="axis" textAnchor="middle">{new Date(t).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}</text>)}
        <path d={path} fill="none" stroke="var(--ink)" strokeWidth="2" strokeLinejoin="round" />
        {(() => { const p = history[history.length - 1]; return <circle cx={xs(p.t)} cy={ys(p.score)} r="4.5" fill={ZC[zoneOf(p.score).key]} stroke="#fff" strokeWidth="2" />; })()}
        {h && (
          <g>
            <line x1={xs(h.t)} x2={xs(h.t)} y1={pad.t} y2={height - pad.b} className="crosshair" />
            <circle cx={xs(h.t)} cy={ys(h.score)} r="4.5" fill={ZC[zoneOf(h.score).key]} stroke="#fff" strokeWidth="2" />
          </g>
        )}
      </svg>
      {h && (
        <div className="tooltip" style={{ left: Math.min(Math.max(xs(h.t), 80), width - 120) }}>
          <div className="tt-date">{fmtD(h.d)}</div>
          <div className="tt-row"><span>Score</span><b>{h.score} · {zoneOf(h.score).name}</b></div>
        </div>
      )}
    </div>
  );
}

const STEPS = [
  { key: 'down', n: 1, title: 'Watch, don’t buy yet', text: 'Early signals still point down. Staged investors mostly wait: cheap can get cheaper, and leverage makes it worse.' },
  { key: 'bottoming', n: 2, title: 'Maybe a small first step', text: 'The slide may be slowing. Some take a small starter position, sized so a further drop would not hurt much.' },
  { key: 'early', n: 3, title: 'Add as signals hold', text: 'Early signals are improving. Staged investors add in pieces as the improvement lasts week after week.' },
  { key: 'recovery', n: 4, title: 'Turn confirmed', text: 'The cheapest prices are usually behind by now. The main risk left is a relapse, so they keep watching the early signals.' },
];

function TurnaroundInner({ data, s, d }) {
  const r = useMemo(() => (data ? turnaround(data) : null), [data]);
  const stress = useMemo(() => {
    const pick = (name) => {
      const p = WHATIF_PRESETS.find((x) => x.name === name);
      return { name, note: p.note, ...whatIf(s, d, { ...WHATIF_DEFAULTS, ...p.v }) };
    };
    return [pick('Credit relief'), pick('Risk-off'), pick('2020-style panic')];
  }, [s, d]);

  if (!r) return <div className="panel pad"><div className="chart-empty">The turnaround score appears once the data feed has loaded.</div></div>;
  const zc = ZC[r.zone.key] || '#9aa5b4';
  const delta = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)}`);
  const groupOrder = ['leading', 'coincident', 'reversal', 'lagging', 'beyond'];

  return (
    <div className="turn">
      <div className="turn-top">
        <div className="panel pad turn-score">
          <div className="eyebrow">Turnaround score · as of {fmtD(r.asOf)}</div>
          <div className="score-wrap">
            <Gauge score={r.score} />
            <div className="score-num" style={{ color: zc }}>{r.score}<span>/100</span></div>
            <div className="score-zone" style={{ color: zc }}>{r.zone.name}</div>
          </div>
          <div className="score-deltas">
            <div><span>vs 1 week ago</span><b className={r.change7 > 0 ? 'pos' : r.change7 < 0 ? 'neg' : ''}>{delta(r.change7)}</b></div>
            <div><span>vs 1 month ago</span><b className={r.change30 > 0 ? 'pos' : r.change30 < 0 ? 'neg' : ''}>{delta(r.change30)}</b></div>
            <div><span>Days in this zone</span><b>{r.streakDays}</b></div>
          </div>
          <div className={`confirm ${r.confirmed ? 'yes' : ''}`}>
            {r.confirmed
              ? `Confirmed: the score has been 70+ for ${r.above70} trading days (two weeks or more).`
              : r.above70 > 0
              ? `Confirmation building: ${r.above70} of 10 trading days at 70+.`
              : 'Not confirmed. A broad turn counts as confirmed after the score stays at 70+ for two weeks (10 trading days).'}
          </div>
          <p className="score-explain">50 means the evidence is balanced. Above 55, more signals are improving than worsening; below 45, more are worsening.</p>
        </div>

        <div className="panel pad turn-stage">
          <div className="eyebrow">Where we are in the cycle</div>
          <div className={`stage-name st-${r.stage.key}`}>{r.stage.name}</div>
          <p className="stage-plain">{r.stage.plain}</p>
          <div className="groups-mini">
            {groupOrder.map((g) => {
              const c = r.counts[g];
              const v = g === 'leading' ? r.lead : null;
              return (
                <div key={g} className="gm-row">
                  <div className="gm-head"><b>{GROUPS[g].name}</b><span>{c.up} improving · {c.flat} neutral · {c.down} worsening</span></div>
                  <div className="gm-bar">
                    {c.up > 0 && <span className="up" style={{ flex: c.up }} />}
                    {c.flat > 0 && <span className="flat" style={{ flex: c.flat }} />}
                    {c.down > 0 && <span className="down" style={{ flex: c.down }} />}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="muted small">A turn usually shows up in the early signals first, then in market confirmation, and only later in the late ones.</p>
        </div>
      </div>

      <div className="panel pad">
        <h3 className="panel-title">Daily history</h3>
        <p className="intro">The score recalculated for every trading day, using only what was known that day. Hover to see any day.</p>
        <HistoryChart history={r.history} />
        <div className="zone-legend">
          {ZONES.map((z) => <span key={z.key}><i style={{ background: ZC[z.key] }} />{z.from}–{z.to} {z.label}</span>)}
        </div>
      </div>

      <div className="panel pad">
        <h3 className="panel-title">The {r.signals.length} signals behind the score</h3>
        <p className="intro">Each is scored improving (+), neutral (·) or worsening (−) from its latest reading. Early signals count most.</p>
        {groupOrder.map((g) => (
          <div key={g} className="sig-group">
            <div className="sig-group-head"><b>{GROUPS[g].name}</b><span>{GROUPS[g].blurb}</span></div>
            <ul className="sig-list">
              {r.signals.filter((x) => x.group === g).map((x) => {
                const st = x.result ? x.result.state : null;
                return (
                  <li key={x.key} className={st === 1 ? 'up' : st === -1 ? 'down' : st === 0 ? 'flat' : 'na'}>
                    <span className="sig-ic">{st === 1 ? '+' : st === -1 ? '−' : st === 0 ? '·' : '?'}</span>
                    <div className="sig-body">
                      <div className="sig-top"><b>{x.name}</b><span className="sig-reading">{x.result ? x.result.reading : 'no data'}</span></div>
                      <div className="sig-detail">{x.result ? x.result.detail : 'This source did not load today.'}</div>
                      <div className="sig-plain">{x.plain}</div>
                      <Defs texts={[x.name, x.result?.reading, x.result?.detail, x.plain]} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {r.missing.length > 0 && <p className="muted small">Not loaded today, left out of the score: {r.missing.join(', ')}.</p>}
        <p className="muted small">New bond issuance and fund-flow data aren't freely available. The HYG fund's trend and the VIX curve stand in for them.</p>
      </div>

      <div className="two-col">
        <div className="panel pad">
          <h3 className="panel-title">The staged-buying playbook</h3>
          <p className="intro">How investors who buy in stages typically act at each point in the cycle. The highlighted step matches today. This illustrates the method; it is not a recommendation.</p>
          <ol className="playbook">
            {STEPS.map((st) => (
              <li key={st.key} className={st.key === r.stage.key ? 'on' : ''}>
                <span className="pb-n">{st.n}</span>
                <div><b>{st.title}</b><p>{st.text}</p></div>
                {st.key === r.stage.key && <span className="pb-now">Now</span>}
              </li>
            ))}
          </ol>
        </div>
        <div className="panel pad">
          <h3 className="panel-title">Size for being wrong</h3>
          <p className="intro">Pros assume their view could be wrong and size so being wrong won't sink them. Here is what PDI's price might do in each case, starting from ${s.price.toFixed(2)}:</p>
          <div className="stress-list">
            {stress.map((x) => (
              <div key={x.name} className={`stress ${x.dPrice >= 0 ? 'good' : 'bad'}`}>
                <div><b>{x.name === 'Credit relief' ? 'If you’re right' : x.name === 'Risk-off' ? 'If you’re wrong' : 'If it gets ugly'}</b><span>{x.name} · {x.note}</span></div>
                <div className="stress-v"><b>${x.newPrice.toFixed(2)}</b><span>{x.pricePct >= 0 ? '+' : '−'}{Math.abs(x.pricePct).toFixed(0)}%</span></div>
              </div>
            ))}
          </div>
          <p className="muted small">PDI's {s.leverage}% leverage multiplies portfolio moves by about {d.equityMultiplier.toFixed(2)}× at the NAV level, and the discount usually widens in a sell-off. These are rough estimates from the What-if model.</p>
        </div>
      </div>

      <p className="callout neutral turn-warn">
        <b>What this score can and can't do.</b> It counts how many of the signals credit specialists watch are improving.
        It doesn't know when a turn will come. Past turns often followed within months once several early signals lined up,
        but timing varies a lot and false starts are common, where spreads ease for a few weeks and then widen again.
        Educational tool only, not financial advice.
      </p>
    </div>
  );
}

export default function Turnaround(props) {
  return <Gloss>{TurnaroundInner(props)}</Gloss>;
}
