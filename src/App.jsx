import React, { useEffect, useMemo, useState } from 'react';
import WhatIf from './WhatIf.jsx';
import {
  DEFAULT_STATE, TREND_LABELS, derive, classify, parseQuickUpdate, autoFromData, weeklyTable,
} from './engine.js';

const STATE_KEY = 'pdi-tracker-state-v1';
const HISTORY_KEY = 'pdi-tracker-history-v1';
const AUTO_KEY = 'pdi-tracker-auto-v1';
const REFRESH_MS = 30 * 60 * 1000;

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (key === STATE_KEY) {
      return { ...fallback, ...parsed, trends: { ...fallback.trends, ...parsed.trends }, scen: { ...fallback.scen, ...parsed.scen } };
    }
    return parsed;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

const pct = (v, dp = 2) => `${v >= 0 ? '' : '−'}${Math.abs(v).toFixed(dp)}%`;
const signed = (v, dp = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}`;

// ---------------------------------------------------------------------------
// Small UI pieces
// ---------------------------------------------------------------------------
function NumInput({ label, value, onChange, min, max, step, unit, hint, live }) {
  return (
    <div className="num">
      <div className="num-head">
        <label>{label}{live && <span className="live-tag" title={`Filled from ${live}`}>live</span>}</label>
        <div className="num-box">
          {unit === '$' && <span className="unit">$</span>}
          <input
            type="number"
            value={value}
            step={step}
            onChange={(e) => onChange(e.target.value === '' ? 0 : parseFloat(e.target.value))}
          />
          {unit && unit !== '$' && <span className="unit">{unit}</span>}
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(Math.max(value, min), max)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function TrendPicker({ metric, value, onChange, label }) {
  const labels = TREND_LABELS[metric];
  const goodWhenDown = ['oas', 'hyYield', 'y2', 'discount'].includes(metric);
  return (
    <div className="trend">
      <span className="trend-label">{label}</span>
      <div className="seg">
        {['up', 'flat', 'down'].map((k) => {
          const tone = k === 'flat' ? 'neutral' : (k === 'down') === goodWhenDown ? 'good' : 'bad';
          return (
            <button
              key={k}
              className={`seg-btn ${value === k ? `on ${tone}` : ''}`}
              onClick={() => onChange(k)}
              title={labels[k]}
            >
              {k === 'up' ? '▲' : k === 'down' ? '▼' : '▬'} {labels[k]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Stat({ label, value, sub, tone, explain }) {
  return (
    <div className={`stat ${tone || ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
      {explain && <div className="stat-explain">{explain}</div>}
    </div>
  );
}

function Card({ title, kicker, children, className, intro }) {
  return (
    <section className={`card ${className || ''}`}>
      {kicker && <div className="kicker">{kicker}</div>}
      {title && <h2>{title}</h2>}
      {intro && <p className="intro">{intro}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
export default function App() {
  const [s, setS] = useState(() => load(STATE_KEY, DEFAULT_STATE));
  const [history, setHistory] = useState(() => load(HISTORY_KEY, []));
  const [quick, setQuick] = useState('');
  const [parseLog, setParseLog] = useState([]);
  const [armed, setArmed] = useState(null); // two-click confirm for destructive buttons
  const confirmClick = (key, fn) => { if (armed === key) { fn(); setArmed(null); } else { setArmed(key); setTimeout(() => setArmed((a) => (a === key ? null : a)), 4000); } };

  const [autoMode, setAutoMode] = useState(() => load(AUTO_KEY, true));
  const [liveData, setLiveData] = useState(null);
  const [liveStatus, setLiveStatus] = useState('loading'); // loading | ok | missing
  const [applied, setApplied] = useState([]);

  useEffect(() => save(AUTO_KEY, autoMode), [autoMode]);
  useEffect(() => save(STATE_KEY, s), [s]);

  // Load the data feed (public/data.json, refreshed by the scheduled GitHub Action)
  async function loadData(applyAfter) {
    try {
      const res = await fetch(`./data.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      setLiveData(data);
      setLiveStatus('ok');
      if (applyAfter) applyLive(data);
    } catch {
      setLiveStatus('missing');
    }
  }

  function applyLive(data = liveData) {
    if (!data) return;
    setS((prev) => {
      const { next, applied: list } = autoFromData(data, prev);
      setApplied(list);
      // Record one automatic snapshot per data date
      const asOf = list.find((a) => a.key === 'oas')?.asOf || list[0]?.asOf;
      if (asOf && !data.sample) {
        const nd = derive(next);
        const nr = classify(next, nd);
        setHistory((h) => (h.some((x) => x.t.slice(0, 10) === asOf) ? h : [...h, {
          t: `${asOf}T21:00:00.000Z`, auto: true,
          price: next.price, nav: next.nav, premium: nd.premium, oas: next.oas, hyYield: next.hyYield,
          y2: next.y2, y10: next.y10, vix: next.vix, regime: nr.regime.name, regimeKey: nr.regime.key,
        }].sort((a, b) => a.t.localeCompare(b.t))));
      }
      return next;
    });
  }

  useEffect(() => {
    loadData(autoMode);
    const id = setInterval(() => loadData(load(AUTO_KEY, true)), REFRESH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const liveKeys = useMemo(() => new Map(applied.map((a) => [a.key, a.asOf])), [applied]);
  const lv = (k) => (liveKeys.has(k) ? `data as of ${liveKeys.get(k)}` : undefined);
  const weeks = useMemo(() => (liveData ? weeklyTable(liveData, 8) : []), [liveData]);
  useEffect(() => save(HISTORY_KEY, history), [history]);

  const d = useMemo(() => derive(s), [s]);
  const r = useMemo(() => classify(s, d), [s, d]);

  const set = (k) => (v) => setS((p) => ({ ...p, [k]: v }));
  const setTrend = (k) => (v) => setS((p) => ({ ...p, trends: { ...p.trends, [k]: v } }));
  const setScen = (k) => (v) => setS((p) => ({ ...p, scen: { ...p.scen, [k]: v } }));

  function applyQuick() {
    if (!quick.trim()) return;
    const { next, log } = parseQuickUpdate(quick, s);
    setS(next);
    setParseLog(log);
  }

  function snapshot() {
    const entry = {
      t: new Date().toISOString(),
      price: s.price, nav: s.nav, premium: d.premium, oas: s.oas, hyYield: s.hyYield,
      y2: s.y2, y10: s.y10, vix: s.vix, regime: r.regime.name, regimeKey: r.regime.key,
    };
    setHistory((h) => [...h, entry]);
  }

  function exportHistory() {
    const blob = new Blob([JSON.stringify({ state: s, history }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pdi-tracker-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function importHistory(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((txt) => {
      try {
        const data = JSON.parse(txt);
        if (Array.isArray(data.history)) setHistory(data.history);
        if (data.state) setS({ ...DEFAULT_STATE, ...data.state, trends: { ...DEFAULT_STATE.trends, ...data.state.trends }, scen: { ...DEFAULT_STATE.scen, ...data.state.scen } });
      } catch {
        setParseLog([{ ok: false, msg: 'That file could not be read as a tracker export.' }]);
      }
    });
    e.target.value = '';
  }

  const trendHints = useMemo(() => buildTrendHints(history), [history]);

  // Decomposition bar for HY effective yield
  const tsyShare = Math.max(0, Math.min(100, (d.hyTsyComponent / s.hyYield) * 100));

  return (
    <div className="app">
      <header className="top">
        <div>
          <div className="eyebrow">Credit regime tracker</div>
          <h1>PDI Turnaround &amp; Intermarket Monitor</h1>
          <p className="sub">PIMCO Dynamic Income Fund · HY spreads · Treasury curve · discount to NAV</p>
        </div>
        <div className={`badge ${r.regime.key}`}>
          <span className="badge-dot" />
          <div>
            <div className="badge-k">Current regime</div>
            <div className="badge-name">{r.regime.name}</div>
            <div className="badge-score">{r.passCount} pass · {r.checks.length - r.passCount - r.failCount} watch · {r.failCount} fail</div>
            <div className="badge-plain">{REGIME_PLAIN[r.regime.key]}</div>
          </div>
        </div>
      </header>

      <details className="card glossary">
        <summary><b>New here? Key terms in plain English</b> <span>(click to open)</span></summary>
        <dl>
          {GLOSSARY.map(([t, d]) => (<div key={t}><dt>{t}</dt><dd>{d}</dd></div>))}
        </dl>
      </details>

      {/* LIVE DATA */}
      <Card kicker="Automatic updates" title="Live data feed" className="live" intro="Market numbers pulled in automatically every weekday. Green ✓ means that number arrived. In the table, green means the number moved in a good direction for PDI that week and red means a bad one.">
        {liveStatus === 'loading' && <p className="note">Loading data feed…</p>}
        {liveStatus === 'missing' && (
          <p className="note">No data feed found. Once deployed to GitHub, the scheduled workflow pulls fresh data each weekday and this panel fills in automatically. Manual inputs still work.</p>
        )}
        {liveStatus === 'ok' && liveData && (
          <>
            <div className="live-top">
              <div>
                <div className="live-asof">
                  {liveData.sample ? 'Sample data (deploy to GitHub for live data)' : `Data pulled ${new Date(liveData.generatedAt).toLocaleString()}`}
                </div>
                <div className="sources">
                  {Object.entries(liveData.sources || {}).map(([k, v]) => (
                    <span key={k} className={`src ${v.ok ? 'ok' : 'miss'}`} title={v.ok ? `${v.source}, last ${v.last}` : `${v.source}: ${v.error}`}>
                      {v.ok ? '✓' : '✗'} {SOURCE_NAMES[k] || k}{v.ok && v.last ? ` · ${v.last.slice(5)}` : ''}
                    </span>
                  ))}
                </div>
              </div>
              <div className="live-actions">
                <label className="check">
                  <input type="checkbox" checked={autoMode} onChange={(e) => { setAutoMode(e.target.checked); if (e.target.checked) applyLive(); }} />
                  Auto-apply on load
                </label>
                <button className="primary" onClick={() => loadData(true)}>Apply latest data</button>
              </div>
            </div>
            {applied.length > 0 && (
              <details className="applied">
                <summary>{applied.length} inputs and trends set from data. Coverage, leverage and the historical premium stay manual.</summary>
                <ul>
                  {applied.map((a) => <li key={a.key}><span>{a.label}</span><b>{a.value}</b></li>)}
                </ul>
              </details>
            )}
            {weeks.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Week ending</th><th>Price</th><th>NAV</th><th>Prem/Disc</th><th>HY OAS</th><th>HY Yld</th><th>2Y</th><th>10Y</th><th>VIX</th></tr>
                  </thead>
                  <tbody>
                    {weeks.map((w, i) => {
                      const prev = weeks[i + 1];
                      const cell = (k, f) => {
                        if (w[k] == null) return <td key={k}>—</td>;
                        const ch = prev && prev[k] != null ? w[k] - prev[k] : 0;
                        const goodDown = ['oas', 'hyYield', 'y2', 'vix'].includes(k);
                        const tone = Math.abs(ch) < 1e-9 ? '' : (ch < 0) === goodDown ? 'up-good' : 'up-bad';
                        return <td key={k} className={prev ? tone : ''}>{f(w[k])}</td>;
                      };
                      return (
                        <tr key={w.end}>
                          <td>{w.end}</td>
                          {cell('price', (v) => `$${v.toFixed(2)}`)}
                          {cell('nav', (v) => `$${v.toFixed(2)}`)}
                          {cell('premium', (v) => pct(v, 1))}
                          {cell('oas', (v) => v.toFixed(2))}
                          {cell('hyYield', (v) => v.toFixed(2))}
                          {cell('y2', (v) => v.toFixed(2))}
                          {cell('y10', (v) => v.toFixed(2))}
                          {cell('vix', (v) => v.toFixed(1))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Card>

      {/* QUICK UPDATE */}
      <Card kicker="Quick update" title="Paste a plain-English market update" className="quick" intro="Optional. Type a change you read in the news, and the matching inputs below will update.">
        <div className="quick-row">
          <textarea
            value={quick}
            onChange={(e) => setQuick(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) applyQuick(); }}
            placeholder={'e.g. 2Y yield dropped 10 bps, HY OAS jumped 20 bps, PDI price is $13.15, NAV is $14.25\nOAS narrowing for 4 weeks with lower highs; VIX 19; fed pause; stocks choppy'}
            rows={3}
          />
          <div className="quick-actions">
            <button className="primary" onClick={applyQuick}>Apply update</button>
            <span className="hint">Ctrl/⌘ + Enter</span>
          </div>
        </div>
        {parseLog.length > 0 && (
          <ul className="parse-log">
            {parseLog.map((l, i) => (
              <li key={i} className={l.ok ? 'ok' : 'miss'}>{l.ok ? '✓' : '✗'} {l.msg}</li>
            ))}
          </ul>
        )}
        <details className="syntax">
          <summary>What the parser understands</summary>
          <p>
            Metrics: <code>PDI price</code>, <code>NAV</code>, <code>HY OAS</code> / <code>spreads</code>,{' '}
            <code>HY effective yield</code>, <code>2Y</code>, <code>10Y</code>, <code>VIX</code>, <code>coverage</code>,{' '}
            <code>leverage</code>. Moves: <code>dropped 10 bps</code>, <code>rose 0.05</code>, <code>up 1.5%</code> (prices).
            Levels: <code>is 3.40</code>, <code>at 4.1%</code>, <code>to 310 bps</code>. Trends: <code>OAS narrowing for 4 weeks</code>,{' '}
            <code>lower highs</code>, <code>discount narrowing</code>, <code>NAV falling</code>, <code>stocks choppy</code>,{' '}
            <code>fed easing / pause / hiking</code>.
          </p>
        </details>
      </Card>

      <WhatIf s={s} d={d} onChange={(w) => setS((p) => ({ ...p, whatif: w }))} />

      <div className="grid-main">
        {/* LEFT: INPUTS */}
        <div className="col">
          <Card kicker="Inputs" title="PDI fund" intro="Facts about the fund itself. Price and NAV fill in automatically; the rest you can update from PIMCO's monthly reports.">
            <NumInput label="Market price" hint="What one share costs on the stock market today." live={lv('price')} unit="$" value={s.price} onChange={set('price')} min={5} max={30} step={0.01} />
            <NumInput label="NAV" hint="Net asset value: what PDI's holdings are actually worth, per share." live={lv('nav')} unit="$" value={s.nav} onChange={set('nav')} min={5} max={30} step={0.01} />
            <NumInput label="Monthly distribution" hint="Cash PDI pays per share each month. Check PIMCO's site; this one is not automatic." unit="$" value={s.monthlyDist} onChange={set('monthlyDist')} min={0} max={0.5} step={0.0005} />
            <NumInput label="Distribution coverage" unit="%" value={s.coverage} onChange={set('coverage')} min={50} max={150} step={1} hint="Net investment income ÷ distributions (from PIMCO's monthly UNII report)." />
            <NumInput label="Effective leverage" unit="%" value={s.leverage} onChange={set('leverage')} min={0} max={60} step={0.5} hint="PDI has typically run roughly 37–42% of total managed assets." />
            <div className="two">
              <NumInput label="Hist. avg premium" hint="PDI's usual price vs NAV over the years." unit="%" value={s.histMeanPrem} onChange={set('histMeanPrem')} min={-15} max={20} step={0.1} />
              <NumInput label="Hist. std dev" hint="How much that usually swings." unit="pts" value={s.histStdPrem} onChange={set('histStdPrem')} min={0.5} max={15} step={0.1} />
            </div>
          </Card>

          <Card kicker="Inputs" title="Credit" intro="How nervous lenders are about riskier companies. PDI owns a lot of this kind of debt, so these numbers matter most.">
            <NumInput label="ICE BofA US HY OAS" live={lv('oas')} unit="%" value={s.oas} onChange={set('oas')} min={2} max={12} step={0.01} hint="Extra yield investors demand to lend to riskier companies. Rising = fear (bad for PDI); falling = confidence (good)." />
            <NumInput label="ICE BofA US HY Effective Yield" hint="Total yield on junk bonds = Treasury yield + OAS. Higher usually means bond prices fell." live={lv('hyYield')} unit="%" value={s.hyYield} onChange={set('hyYield')} min={3} max={16} step={0.01} />
            <NumInput label="Weeks the OAS trend has held" hint="Turns usually need 3+ weeks to be trusted." live={lv('oasWeeks')} unit="wks" value={s.oasWeeks} onChange={set('oasWeeks')} min={0} max={12} step={1} />
            <label className="check">
              <input type="checkbox" checked={s.oasLowerHighs} onChange={(e) => set('oasLowerHighs')(e.target.checked)} />
              OAS is making <b>lower highs</b> on each bounce
            </label>
          </Card>

          <Card kicker="Inputs" title="Rates & backdrop" intro="Interest rates and market fear. PDI borrows money, so short-term rates change its costs.">
            <NumInput label="2-Year Treasury" hint="Short-term rate. Tracks where the Fed is headed and drives PDI's borrowing cost. Lower is better for PDI." live={lv('y2')} unit="%" value={s.y2} onChange={set('y2')} min={0} max={7} step={0.01} />
            <NumInput label="10-Year Treasury" hint="Long-term rate. Affects the value of PDI's longer bonds. Lower is generally better for PDI." live={lv('y10')} unit="%" value={s.y10} onChange={set('y10')} min={0} max={7} step={0.01} />
            <div className="fed">
              <span className="trend-label">Fed rate expectations</span>
              <div className="seg">
                {[['easing', 'Easing'], ['pause', 'Pause'], ['tightening', 'Tightening']].map(([k, l]) => (
                  <button key={k} className={`seg-btn ${s.fed === k ? `on ${k === 'easing' ? 'good' : k === 'pause' ? 'neutral' : 'bad'}` : ''}`} onClick={() => set('fed')(k)}>{l}</button>
                ))}
              </div>
            </div>
            <NumInput label="VIX" live={lv('vix')} unit="" value={s.vix} onChange={set('vix')} min={9} max={60} step={0.5} hint="Used to tell a healthy rate pullback from a flight-to-safety drop." />
            <NumInput label="Funding spread over 2Y (assumption)" unit="%" value={s.repoSpread} onChange={set('repoSpread')} min={0} max={2} step={0.05} />
          </Card>

          <Card kicker="Inputs" title="Multi-week trend direction (2–4+ weeks)" intro="Which way each number has been heading over the last month. Green buttons are good for PDI, red are bad.">
            <p className="note">{applied.length ? 'Set automatically from the 4-week change in the data feed. You can still override them.' : 'Set these from what you see on a weekly chart, not one or two days of moves.'}</p>
            <TrendPicker metric="oas" label="HY OAS" value={s.trends.oas} onChange={setTrend('oas')} />
            <TrendPicker metric="hyYield" label="HY effective yield" value={s.trends.hyYield} onChange={setTrend('hyYield')} />
            <TrendPicker metric="y2" label="2Y Treasury" value={s.trends.y2} onChange={setTrend('y2')} />
            <TrendPicker metric="y10" label="10Y Treasury" value={s.trends.y10} onChange={setTrend('y10')} />
            <TrendPicker metric="discount" label="PDI discount" value={s.trends.discount} onChange={setTrend('discount')} />
            <TrendPicker metric="nav" label="PDI NAV" value={s.trends.nav} onChange={setTrend('nav')} />
            <TrendPicker metric="equities" label="Equities (S&P 500)" value={s.trends.equities} onChange={setTrend('equities')} />
          </Card>
        </div>

        {/* RIGHT: OUTPUTS */}
        <div className="col">
          <Card kicker="Readout" title="Valuation & yield" intro="Is PDI cheap or expensive, and how much does it pay? These are calculated from the inputs.">
            <div className="stats">
              <Stat label="Premium / discount" value={pct(d.premium)} sub={d.discountSignal.label} tone={d.discountSignal.tone} explain="Negative = shares sell for less than the holdings are worth (a sale)." />
              <Stat label="Discount z-score" value={signed(d.z)} sub={d.zSignal.label} tone={d.zSignal.tone} explain="How unusual today's discount is. Below −1 = cheaper than normal." />
              <Stat label="Dist. yield on price" value={pct(d.distYieldPrice)} sub={`$${d.annualDist.toFixed(3)} / yr`} explain="What you'd earn per year buying at today's price." />
              <Stat label="Dist. yield on NAV" value={pct(d.distYieldNav)} sub="What the portfolio must earn" explain="If PDI can't earn this, the payout may get cut." />
              <Stat label="2s10s curve" value={`${signed(d.curveBps, 0)} bp`} sub={d.curveShape} explain="10Y minus 2Y. Upward slope is normal and healthy." />
              <Stat label="Levered carry" value={`${signed(d.carrySpread)} pts`} sub={`HY yield − est. funding ${d.fundingCost.toFixed(2)}%`} tone={d.carrySpread > 2.5 ? 'good' : d.carrySpread > 1 ? 'neutral' : 'bad'} explain="Profit on borrowed money: what PDI earns minus what it pays to borrow." />
            </div>
          </Card>

          <Card kicker="Regime" title="Regime classification" className={`regime ${r.regime.key}`} intro="The overall picture. ✓ = good sign, ! = watch, ✗ = warning sign.">
            <div className={`regime-head ${r.regime.key}`}>
              <div className="regime-name">{r.regime.name}</div>
              <p>{r.regime.blurb}</p>
            </div>
            <ul className="checks">
              {r.checks.map((c) => (
                <li key={c.label} className={c.status}>
                  <span className="ic">{c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : c.status === 'warn' ? '!' : '·'}</span>
                  <div>
                    <div className="c-label">{c.label}</div>
                    <div className="c-detail">{c.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card kicker="Mechanics" title="How the pieces interact right now" intro="Why the numbers above matter for PDI, explained with today's values. The shaded box in each part is the bottom line.">
            <div className="mech">
              <h3><span className="num-tag">1</span> 2-Year Treasury → PDI leverage &amp; financing</h3>
              <p>
                The 2Y yield is the market's best guess of the Fed's path over the next two years, and PDI's reverse-repo
                borrowing reprices off short rates. At a 2Y of <b>{s.y2.toFixed(2)}%</b> plus an assumed{' '}
                <b>{s.repoSpread.toFixed(2)}%</b> funding spread, borrowed money costs roughly <b>{d.fundingCost.toFixed(2)}%</b>{' '}
                against an HY yield of <b>{s.hyYield.toFixed(2)}%</b>, a carry of <b>{d.carrySpread.toFixed(2)} pts</b> on the{' '}
                ~{s.leverage}% of assets that are borrowed.
              </p>
              <p className={`callout ${r.panicRateDrop ? 'bad' : s.trends.y2 === 'down' ? 'good' : s.trends.y2 === 'up' ? 'bad' : 'neutral'}`}>
                {r.panicRateDrop
                  ? 'Read: PANIC DROP. The 2Y is falling while stress rises (VIX ≥ 28, or stocks falling with spreads widening). Cheaper funding is swamped by credit losses — this is a flight to safety, not relief.'
                  : s.trends.y2 === 'down'
                  ? `Read: HEALTHY PULLBACK. The 2Y is easing with ${s.fed === 'easing' ? 'easing' : s.fed === 'pause' ? 'paused' : 'tightening'} Fed expectations and VIX at ${s.vix}. Lower funding costs widen PDI's carry without a credit scare.`
                  : s.trends.y2 === 'up'
                  ? 'Read: FUNDING PRESSURE. A rising 2Y lifts borrowing costs, squeezes net investment income, and can pressure coverage and NAV.'
                  : 'Read: FRONT END ANCHORED. Funding costs are stable; spreads and NAV are doing the driving.'}
              </p>
              <p className="muted">
                Curve: 2s10s at {signed(d.curveBps, 0)} bp ({d.curveShape.toLowerCase()}). A curve steepening because the
                2Y falls (bull steepener) is usually friendlier to leveraged credit than one steepening because the 10Y rises
                (bear steepener).
              </p>
            </div>

            <div className="mech">
              <h3><span className="num-tag">2</span> HY OAS vs. effective yield vs. equities</h3>
              <p>
                The HY effective yield (<b>{s.hyYield.toFixed(2)}%</b>) is two things added together: a Treasury
                component (~<b>{d.hyTsyComponent.toFixed(2)}%</b>, roughly the yield on Treasuries matching the index's
                cash flows) and the <b>OAS</b> (<b>{s.oas.toFixed(2)}%</b>), the extra compensation for default and liquidity
                risk measured over the Treasury <i>spot curve</i>, with bond call options stripped out.
              </p>
              <div className="decomp">
                <div className="decomp-bar">
                  <div className="seg-tsy" style={{ width: `${tsyShare}%` }}>Treasury {d.hyTsyComponent.toFixed(2)}%</div>
                  <div className="seg-oas" style={{ width: `${100 - tsyShare}%` }}>OAS {s.oas.toFixed(2)}%</div>
                </div>
              </div>
              <p>
                That split matters: total yield can fall because Treasuries rallied while OAS <i>widened</i> (a risk-off
                signal hiding inside a lower yield), or because OAS compressed (genuine credit relief).
                {s.trends.hyYield === 'down' && s.trends.oas === 'up' && ' That is the pattern right now: the yield drop is coming from Treasuries, not credit healing.'}
                {s.trends.hyYield === 'down' && s.trends.oas === 'down' && ' Right now both are falling, so credit is genuinely healing.'}
              </p>
              <p className={`callout ${r.oasRolling ? 'good' : s.trends.oas === 'up' ? 'bad' : 'neutral'}`}>
                {r.oasRolling
                  ? `Read: OAS has narrowed for ${s.oasWeeks} weeks with lower highs. Historically credit often turns first, while equities are still choppy${s.trends.equities !== 'up' ? ' (as they are now)' : ''}, which is why CEF prices can stabilize ahead of a broad equity recovery.`
                  : s.trends.oas === 'up'
                  ? 'Read: Spreads are still widening. Until OAS stops making higher highs, CEF price stabilization is fragile even if equities bounce.'
                  : `Read: No confirmed credit turn. Look for OAS to hold below a prior peak for 2–4+ weeks${s.oasLowerHighs ? '' : ' and make lower highs'}.`}
              </p>
              <p className="muted">
                Level context: OAS {s.oas < 3 ? 'below 3% is historically tight, so upside comes mostly from carry, not compression' : s.oas < 4.5 ? 'between 3% and 4.5% is near long-run normal' : s.oas < 6.5 ? 'between 4.5% and 6.5% prices in meaningful stress, which leaves room to compress' : 'above 6.5% has historically coincided with recession-type stress'}.
              </p>
            </div>

            <div className="mech">
              <h3><span className="num-tag">3</span> Discount to NAV &amp; the monthly payout cushion</h3>
              <p>
                At a <b>{pct(d.premium)}</b> {d.premium < 0 ? 'discount' : 'premium'}, each $1.00 of PDI's portfolio costs{' '}
                <b>${(s.price / s.nav).toFixed(3)}</b>. The distribution is paid on shares, so buying below NAV lifts your yield from{' '}
                {pct(d.distYieldNav)} (on NAV) to <b>{pct(d.distYieldPrice)}</b> (on price).
              </p>
              <p>
                Torque: with ~{s.leverage}% leverage, a 1% move in the underlying portfolio moves NAV by about{' '}
                <b>{d.equityMultiplier.toFixed(2)}%</b>. If spreads tighten <i>and</i> the discount narrows, both effects stack
                on the price; in a sell-off they stack the other way.
              </p>
              <p className={`callout ${s.coverage >= 100 ? 'good' : s.coverage >= 90 ? 'neutral' : 'bad'}`}>
                Coverage at {s.coverage}%: {s.coverage >= 100
                  ? 'income is paying the distribution.'
                  : `the payout is running ahead of income. Shortfalls get covered by undistributed income (UNII), gains, or return of capital (ROC). Destructive ROC erodes NAV over time, and sustained shortfalls raise the odds of a cut, which typically widens the discount.`}
              </p>
              {r.taxLossSeason && (
                <p className="callout neutral">
                  Seasonal note: November–December tax-loss selling often pushes CEF discounts wider for reasons unrelated
                  to fundamentals. That pressure tends to ease in January.
                </p>
              )}
            </div>
          </Card>

          <Card kicker="Tracking" title="Snapshot history" intro="A diary of readings. One row is saved automatically each day new data arrives; you can also save your own.">
            <div className="hist-actions">
              <button className="primary" onClick={snapshot}>Save snapshot</button>
              <button onClick={exportHistory}>Export JSON</button>
              <label className="btn-like">
                Import JSON
                <input type="file" accept="application/json" onChange={importHistory} hidden />
              </label>
              <button onClick={() => confirmClick('reset', () => setS(DEFAULT_STATE))}>{armed === 'reset' ? 'Click again to reset' : 'Reset inputs'}</button>
              {history.length > 0 && (
                <button className="danger" onClick={() => confirmClick('clear', () => setHistory([]))}>{armed === 'clear' ? 'Click again to delete all' : 'Clear history'}</button>
              )}
            </div>
            {trendHints.length > 0 && (
              <ul className="hints">
                {trendHints.map((h) => <li key={h}>{h}</li>)}
              </ul>
            )}
            {history.length === 0 ? (
              <p className="note">Save a snapshot each time you update readings. Once snapshots span two or more weeks, the tracker shows how each metric has moved so you can set the trend toggles from data, not memory.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th><th>Price</th><th>NAV</th><th>Prem/Disc</th><th>OAS</th><th>HY Yld</th><th>2Y</th><th>10Y</th><th>VIX</th><th>Regime</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...history].reverse().map((h, i) => (
                      <tr key={h.t}>
                        <td>{new Date(h.t).toLocaleDateString()}</td>
                        <td>${h.price.toFixed(2)}</td>
                        <td>${h.nav.toFixed(2)}</td>
                        <td>{pct(h.premium, 1)}</td>
                        <td>{h.oas.toFixed(2)}</td>
                        <td>{h.hyYield.toFixed(2)}</td>
                        <td>{h.y2.toFixed(2)}</td>
                        <td>{h.y10.toFixed(2)}</td>
                        <td>{h.vix}</td>
                        <td><span className={`pill ${h.regimeKey}`}>{h.regime.split(' / ')[0]}</span></td>
                        <td>
                          <button className="x" title="Delete" onClick={() => setHistory((all) => all.filter((x) => x.t !== h.t))}>×</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </div>

      <footer className="disclaimer">
        <b>Disclaimer.</b> This is a tracking and educational framework, not financial, investment or tax advice, and not a
        signal that a bottom is in. Regime labels are rules-of-thumb built from the inputs you enter; they cannot predict
        when or whether a turn happens. Leverage, distribution and fund statistics change; confirm them against PIMCO's
        current fund documents and consult a licensed advisor before making investment decisions. The starting values are
        illustrative examples, not live data.
      </footer>
    </div>
  );
}

const REGIME_PLAIN = {
  bear: 'Plain English: conditions are getting worse for PDI. Caution.',
  mixed: 'Plain English: some signs are improving, but no confirmed turn yet.',
  bull: 'Plain English: several signs point to things getting better for PDI.',
};

const GLOSSARY = [
  ['PDI', 'PIMCO Dynamic Income Fund, a closed-end fund that owns mostly riskier bonds and loans and pays a monthly distribution.'],
  ['NAV (net asset value)', 'What everything PDI owns is worth, per share. The share price can be above or below it.'],
  ['Premium / discount', 'How far the share price is from NAV. A −7% discount means you pay $0.93 for $1.00 of holdings.'],
  ['HY (high yield)', 'Bonds from riskier companies, also called junk bonds. They pay more because they are riskier.'],
  ['OAS (spread)', 'The extra yield junk bonds pay over safe Treasuries. Rising = investors are nervous; falling = confident.'],
  ['HY effective yield', 'The total yield on junk bonds: Treasury yield plus OAS.'],
  ['2Y / 10Y Treasury', 'US government bond yields for 2 and 10 years. The 2Y follows the Fed; the 10Y reflects the longer outlook.'],
  ['bp (basis point)', 'One hundredth of a percent. 100 bp = 1%. So +25 bp turns 4.00% into 4.25%.'],
  ['Leverage', 'Borrowed money PDI invests on top of shareholders\' money. It makes gains and losses bigger.'],
  ['Coverage', 'How much of the payout is earned from income. Under 100% means it pays out more than it earns.'],
  ['ROC (return of capital)', 'Part of a payout that is your own money handed back, not earnings. Too much shrinks NAV.'],
  ['VIX', 'The stock market\'s "fear gauge". Under 20 is calm; above 30 is panic.'],
  ['Regime', 'This tool\'s overall label for conditions: Bearish (worsening), Mixed (unclear) or Constructive (improving).'],
];

const SOURCE_NAMES = { oas: 'HY OAS', hyYield: 'HY yield', y2: '2Y', y10: '10Y', ff: 'Fed funds', vix: 'VIX', spx: 'S&P 500', price: 'PDI price', nav: 'PDI NAV' };

// Compare the newest snapshot to the oldest one at least 14 days earlier
function buildTrendHints(history) {
  if (history.length < 2) return [];
  const last = history[history.length - 1];
  const lastT = new Date(last.t).getTime();
  const base = [...history].reverse().find((h) => lastT - new Date(h.t).getTime() >= 14 * 864e5);
  if (!base) return ['Snapshots span less than two weeks, so there is no multi-week trend yet.'];
  const days = Math.round((lastT - new Date(base.t).getTime()) / 864e5);
  const mv = (k, unit = 'bp', mult = 100) => {
    const v = (last[k] - base[k]) * mult;
    return `${v > 0 ? '+' : ''}${v.toFixed(0)} ${unit}`;
  };
  const oasPeakSinceBase = Math.max(...history.filter((h) => new Date(h.t).getTime() >= new Date(base.t).getTime()).map((h) => h.oas));
  return [
    `Over ${days} days: HY OAS ${mv('oas')}, 2Y ${mv('y2')}, 10Y ${mv('y10')}, HY yield ${mv('hyYield')}.`,
    `Premium/discount moved ${(last.premium - base.premium).toFixed(1)} pts; NAV ${((last.nav / base.nav - 1) * 100).toFixed(1)}%.`,
    `OAS is ${((oasPeakSinceBase - last.oas) * 100).toFixed(0)} bp below its highest snapshot in this window.`,
  ];
}
