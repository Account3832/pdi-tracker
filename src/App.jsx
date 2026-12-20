import React, { useEffect, useMemo, useState } from 'react';
import WhatIf from './WhatIf.jsx';
import { longRunOasPct } from './engine.js';
import { LineChart, Sparkline } from './Charts.jsx';
import Outlook from './Outlook.jsx';
import Turnaround from './Turnaround.jsx';
import Holdings from './Holdings.jsx';
import Quant from './Quant.jsx';
import Intelligence from './Intelligence.jsx';
import Diary from './Diary.jsx';
import Record from './Record.jsx';
import BottomFinder from './BottomFinder.jsx';
import { DataBanner, SourceTag, QualityMonitor } from './Quality.jsx';
import { FUND_FACTS } from './agents/facts.js';
import { Gloss, GlossTip, TERMS, Defs } from './Jargon.jsx';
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
      // v2: leverage default moved from 40% to PDI's latest ~36%
      if (parsed._v !== 4) { if (parsed.leverage === 40 || parsed.leverage === 36) parsed.leverage = 36.6; if (parsed.coverage === 94) parsed.coverage = 70; parsed._v = 4; }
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
function AppInner() {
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

  const [range, setRange] = useState('6M');
  const chartSeries = useMemo(() => {
    const ps = liveData?.series?.price, ns = liveData?.series?.nav;
    if (!ps || !ns) return null;
    const days = { '1M': 31, '3M': 92, '6M': 184, '1Y': 366, '5Y': 1830 }[range];
    const lastT = new Date(ps[ps.length - 1][0] + 'T00:00:00Z').getTime();
    const cut = (arr) => arr.filter(([dt]) => new Date(dt + 'T00:00:00Z').getTime() >= lastT - days * 864e5);
    return [{ name: 'Price', color: C_PRICE, data: cut(ps) }, { name: 'NAV', color: C_NAV, data: cut(ns) }];
  }, [liveData, range]);
  const dayChg = useMemo(() => {
    const ps = liveData?.series?.price;
    if (!ps || ps.length < 2) return null;
    const a = ps[ps.length - 2][1], b = ps[ps.length - 1][1];
    return { v: b - a, p: (b / a - 1) * 100 };
  }, [liveData]);
  const asOfLabel = useMemo(() => {
    const last = liveData?.series?.price?.at(-1)?.[0];
    return last ? new Date(last + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  }, [liveData]);

  return (
    <div className="app">
      <nav className="topnav">
        <div className="nav-inner">
          <a href="#overview" className="brand">
            <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
            PDI Tracker
            <span className="brand-sub">Independent research dashboard</span>
          </a>
          <div className="nav-links">
            {NAV.map(([id, l]) => <a key={id} href={`#${id}`}>{l}</a>)}
          </div>
          <span className={`status-pill ${liveStatus === 'ok' && !liveData?.sample ? 'on' : ''}`}>
            <span className="dot" />
            {liveStatus === 'ok' ? (liveData?.sample ? 'Sample data' : `Live · ${asOfLabel}`) : liveStatus === 'loading' ? 'Loading' : 'Manual mode'}
          </span>
        </div>
      </nav>

      <DataBanner data={liveStatus === 'ok' ? liveData : null} />
      {/* HERO */}
      <section id="overview" className="hero">
        <div className="hero-bg" aria-hidden="true" />
        <div className="wrap hero-grid">
          <div className="hero-main panel">
            <div className="ticker-row">
              <span className="ticker">PDI</span>
              <span className="fund-name">PIMCO Dynamic Income Fund · NYSE</span>
            </div>
            <div className="price-row">
              <div className="big-price">${s.price.toFixed(2)}</div>
              {dayChg && (
                <div className={`chg ${dayChg.v >= 0 ? 'pos' : 'neg'}`}>
                  {dayChg.v >= 0 ? '▲' : '▼'} ${Math.abs(dayChg.v).toFixed(2)} ({Math.abs(dayChg.p).toFixed(2)}%)
                  <span> last close</span>
                </div>
              )}
            </div>
            <div className="hero-facts">
              <div><span>NAV</span><b>${s.nav.toFixed(2)}</b><SourceTag data={liveData} k="nav" /></div>
              <div><span>Discount</span><b className={d.premium < 0 ? 'pos' : ''}>{pct(d.premium)}</b><SourceTag calc="price and NAV" /></div>
              <div><span>Distribution rate</span><b>{pct(d.distYieldPrice)}</b><SourceTag calc="the monthly payout × 12 ÷ price" /></div>
              <div><span>Leverage</span><b>{s.leverage}%</b><SourceTag manual={FUND_FACTS.leverage} /></div>
            </div>
            <div className="hero-src">Price: <SourceTag data={liveData} k="price" /></div>
            <div className="dist-trio">
              <div><b>Distribution rate {pct(d.distYieldPrice)}</b><span>What PDI pays out per year as a share of today’s price. It says nothing about whether the payout is earned.</span></div>
              <div><b>Coverage {FUND_FACTS.unii.coverageFytd.toFixed(0)}%</b><span>How much of the payout came from interest income PIMCO actually earned (PIMCO report, {new Date(FUND_FACTS.unii.asOf + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}). Under 100% means the rest came from elsewhere.</span></div>
              <div><b>Return of capital ${FUND_FACTS.fiscalYear.roc.toFixed(2)} of ${FUND_FACTS.fiscalYear.totalDist.toFixed(2)}</b><span>Part of last fiscal year’s payout that was, for tax purposes, your own money handed back rather than income (annual report, FY to June 2026).</span></div>
            </div>
            <div className="chart-head">
              <div className="legend">
                <span><i style={{ background: C_PRICE }} />Market price</span>
                <span><i style={{ background: C_NAV }} />NAV</span>
              </div>
              <div className="seg-tabs" role="tablist">
                {['1M', '3M', '6M', '1Y', '5Y'].map((k) => (
                  <button key={k} role="tab" aria-selected={range === k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{k}</button>
                ))}
              </div>
            </div>
            {chartSeries ? (
              <LineChart series={chartSeries} height={260} format={(v) => `$${v.toFixed(2)}`} ariaLabel="PDI market price and NAV over time" />
            ) : (
              <div className="chart-empty">The price chart appears once the data feed has loaded.</div>
            )}
            <p className="chart-note">When the blue line sits below the orange one, PDI trades at a discount: you pay less than the holdings are worth.</p>
          </div>

          <aside className={`regime-card ${r.regime.key}`}>
            <div className="eyebrow">Current regime</div>
            <div className="regime-title"><span className="pulse" />{r.regime.name}</div>
            <p className="regime-plain">{REGIME_PLAIN[r.regime.key]}</p>
            <div className="score">
              <div className="score-bar">
                <span className="sb-pass" style={{ flex: r.passCount }} />
                <span className="sb-watch" style={{ flex: r.checks.length - r.passCount - r.failCount }} />
                <span className="sb-fail" style={{ flex: r.failCount }} />
              </div>
              <div className="score-legend">
                <span><i className="sb-pass" />{r.passCount} good</span>
                <span><i className="sb-watch" />{r.checks.length - r.passCount - r.failCount} watch</span>
                <span><i className="sb-fail" />{r.failCount} warning</span>
              </div>
            </div>
            <p className="regime-blurb">{r.regime.blurb}</p>
            <ul className="mini-checks">
              {r.checks.slice(0, 4).map((c) => (
                <li key={c.label} className={c.status}>
                  <span className="ic">{c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '!'}</span>
                  <span>{c.label}</span>
                </li>
              ))}
            </ul>
            <a className="link-arrow" href="#signals">See all 7 signals →</a>
          </aside>
        </div>

        {/* METRIC STRIP */}
        <p className="wrap gl-hint">The five numbers that move PDI most. The small coloured tag on each card is the change over the last 4 weeks: green means the move is good for PDI, red means bad. The line shows the last 3 months.</p>
        <div className="wrap metrics">
          {METRICS.map((m) => {
            const ser = liveData?.series?.[m.key];
            const chg = change4w(ser);
            const good = chg == null || Math.abs(chg) < 1e-9 ? null : (chg < 0) === m.goodDown;
            return (
              <div className="metric panel" key={m.key}>
                <div className="metric-top">
                  <span className="metric-label">{m.label}</span>
                  {chg != null && (
                    <span className={`delta ${good == null ? '' : good ? 'pos' : 'neg'}`}>
                      {chg > 0 ? '+' : chg < 0 ? '−' : ''}{m.bp ? `${Math.abs(chg * 100).toFixed(0)} bp` : Math.abs(chg).toFixed(1)}
                    </span>
                  )}
                </div>
                <div className="metric-val">{m.fmt(s[m.key])}</div>
                <Sparkline data={ser ? ser.slice(-63) : null} color={C_PRICE} format={m.fmt} />
                <div className="metric-cap">{liveStatus === 'ok' && !ser ? <span className="stale-note">Not updating: source unavailable. Showing last saved value.</span> : m.cap}</div>
                <SourceTag data={liveData} k={m.key} />
              </div>
            );
          })}
        </div>
      </section>

      <main className="wrap">
        {/* BOTTOM & REVERSAL */}
        <section id="bottom" className="section">
          <SectionHead eyebrow="Bottom & reversal" title="Has the sell-off bottomed, and has it turned?" text="A tested rule that moves through five stages: Calm, Falling, Washout, Bottom signal and Reversal confirmed. It does not pick the exact low; it waits for evidence that the panic is passing, then for the price to confirm." plain="Read the coloured bar left to right. A bottom signal means 3 or more of the 4 signs below showed up within 4 weeks. A reversal is confirmed once PDI’s price is also back above its 40-week average. The table underneath shows how often PDI was higher 6 months later in each stage." />
          <BottomFinder />
        </section>

        {/* MULTI-AGENT INTELLIGENCE */}
        <section id="intel" className="section">
          <SectionHead eyebrow="Credit intelligence" title="What the agents found, and where they disagree" text="Eighteen specialist and helper agents investigate PDI and the credit market from different angles, challenge each other's conclusions, and a chief agent writes the briefing. Educational analysis, not advice." plain="A team of automated analysts each checks one area: credit markets, PDI’s holdings, interest rates, the monthly payout and more. They argue with each other, then a “chief” writes the summary in the box below. Two scores sum it up. Credit Health: how good conditions are for PDI today (0 = very bad, 50 = neutral, 100 = very good). Reversal Conditions: how much evidence there is that things are turning better (0 = none, 100 = a lot). Tap any word with a dotted underline to see what it means." />
          <Intelligence data={liveData} s={s} />
        </section>

        {/* TRACK RECORD */}
        <section id="record" className="section">
          <SectionHead eyebrow="Accountability" title="Track record: every call, graded" text="Each market day the system records a call before the outcome is known, in a permanent, tamper-evident ledger. Calls are graded on PDI’s total return versus cash after 20, 60 and 120 trading days. The method is also tested on history it was not tuned on, against simple benchmarks, after trading costs." plain="This is where you can check whether the system is any good. Every day’s verdict is written down automatically and locked, so it can’t be changed later. Weeks and months later, each one is marked right or wrong. Until a long live record exists, nobody, including this site, can claim it predicts PDI well." />
          <Record />
        </section>

        {/* TURNAROUND */}
        <section id="turnaround" className="section">
          <SectionHead eyebrow="Turnaround tracker" title="Is a turnaround coming, and how close are we?" text="Tracks every day the signals credit specialists watch for a turn: spreads, the riskiest bonds, bank lending, Fed policy, stress indexes, fear and defaults." plain="One number from 0 to 100 that tracks signs of a turnaround in the markets PDI depends on. Under 30: still getting worse. 45–55: balanced, no clear direction. Over 70: clearly improving. It updates every weekday, so you can watch it move over time. It is not a buy or sell signal." />
          <Turnaround data={liveData} s={s} d={d} />
        </section>

        {/* QUANT / POSITION SIZING */}
        <section id="quant" className="section">
          <SectionHead eyebrow="Position sizing" title="When would the rules add or trim?" text="Two rule-based playbooks turn the signals into a position size: one built on how credit value investors describe their approach, one on how systematic funds trade. Both are tested against simply holding PDI." plain="Shows how two sets of rules would size a PDI position today, as a share of the most you’d ever want to hold. 100% = your full amount, 50% = half, 0% = none. The test below shows how those rules would have done in the past compared with simply holding PDI the whole time. Educational only, not advice." />
          <Quant data={liveData} style={s.quantStyle} onStyle={(k) => setS((p) => ({ ...p, quantStyle: k }))} />
        </section>

        {/* HOLDINGS */}
        <section id="holdings" className="section">
          <SectionHead eyebrow="Holdings" title="What PDI owns, and how each part is doing" text="Every slice of the fund is matched to the signals that track it, so you can see which parts are healing and which are still under pressure." plain="PDI is a basket of many bonds and loans. This shows what’s in the basket (from PIMCO’s latest report) and whether the market for each part is improving (green), mixed (yellow) or getting worse (red)." />
          <Holdings data={liveData} s={s} />
        </section>

        {/* OUTLOOK */}
        <section id="outlook" className="section">
          <SectionHead eyebrow="Outlook" title="Where could PDI's price be in 1, 3, 6 and 12 months?" text="A range of plausible prices, not a single prediction. Nobody can know the future price; this shows how wide the possibilities are, based on how PDI has actually moved." plain="Nobody knows where the price will go. This shows a range of reasonable outcomes based on how much PDI’s price usually moves. The middle line is the central estimate; the darker band is where the price lands about half the time, the lighter band about 8 times in 10, if markets behave as they have recently. Real crashes can go beyond these ranges." />
          <Outlook s={s} d={d} data={liveData} opts={s.outlook} onOpts={(o) => setS((p) => ({ ...p, outlook: o }))} />
        </section>

        {/* WHAT-IF */}
        <section id="whatif" className="section">
          <SectionHead eyebrow="Scenario planner" title="What happens to PDI if rates or spreads move?" text="Drag the sliders or pick a ready-made scenario. The estimate starts from today's real readings." plain="Ask “what if?”. Move a slider, for example junk-bond spreads up 1 percentage point (100 bp), and see roughly what that would do to PDI’s price, its holdings’ value and its yield. Results use simple rules of thumb, so treat them as rough guides, not predictions." />
          <WhatIf s={s} d={d} onChange={(w) => setS((p) => ({ ...p, whatif: w }))} />
        </section>

        {/* SIGNALS */}
        <section id="signals" className="section">
          <SectionHead eyebrow="Signals" title="Seven signs that a turn is building" text="✓ good sign · ! worth watching · ✗ warning sign. The regime label above comes from these." plain="Seven checks behind the label at the top of the page: green ✓ = good sign for PDI, yellow ! = worth watching, red ✗ = warning. Below them are the key numbers for whether PDI is cheap or expensive and how much it pays." />
          <div className="two-col">
            <div className="panel pad">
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
                    <Defs texts={[c.label, c.detail]} />
                  </div>
                </li>
              ))}
            </ul>
            </div>
            <div className="panel pad">
              <h3 className="panel-title">Valuation &amp; yield</h3>
              <p className="intro">Is PDI cheap or expensive, and how much does it pay?</p>
            <div className="stats">
              <Stat label="Premium / discount" value={pct(d.premium)} sub={d.discountSignal.label} tone={d.discountSignal.tone} explain="Negative = shares sell for less than the holdings are worth (a sale)." />
              <Stat label="How unusual the discount is" value={signed(d.z)} sub={d.zSignal.label} tone={d.zSignal.tone} explain="0 = a normal discount for PDI. Below −1 = cheaper than usual; below −2 = rarely this cheap. Above +1 = more expensive than usual." />
              <Stat label="Yearly payout ÷ share price" value={pct(d.distYieldPrice)} sub={`$${d.annualDist.toFixed(3)} / yr`} explain="What you'd earn per year buying at today's price." />
              <Stat label="Yearly payout ÷ holdings’ value" value={pct(d.distYieldNav)} sub="What the portfolio must earn" explain="If PDI can't earn this, the payout may get cut." />
              <Stat label="Long vs short rates (10Y − 2Y)" value={`${signed(d.curveBps, 0)} bp`} sub={d.curveShape} explain="Long-term minus short-term interest rates. Positive (long rates higher) is normal and healthy; negative often comes before recessions." />
              <Stat label="Profit on borrowed money" value={`${signed(d.carrySpread)} pts`} sub={`HY yield − est. funding ${d.fundingCost.toFixed(2)}%`} tone={d.carrySpread > 2.5 ? 'good' : d.carrySpread > 1 ? 'neutral' : 'bad'} explain="Profit on borrowed money: what PDI earns minus what it pays to borrow." />
            </div>
            </div>
          </div>
        </section>

        {/* MECHANICS */}
        <section id="mechanics" className="section">
          <SectionHead eyebrow="How it works" title="How the pieces fit together today" text="Why each number matters for PDI, written with today's values. The shaded box in each card is the bottom line." plain="Explains, using today’s numbers, how interest rates, credit spreads, borrowing and PDI’s discount fit together to push its price up or down. The shaded box in each card is the bottom line." />
          <div className="three-col">
            <div className="panel pad">
            <div className="mech">
              <h3><span className="num-tag">1</span> 2-Year Treasury → PDI leverage &amp; financing</h3>
              <p>
                PDI borrows money to buy more bonds, mostly through short-term loans whose rate resets with SOFR (the overnight
                lending rate). The 2-year Treasury shows where markets think those short-term rates are heading. At a {d.fundingBaseLabel} of <b>{d.fundingBase.toFixed(2)}%</b> plus an assumed{' '}
                <b>{s.repoSpread.toFixed(2)}%</b> funding spread, borrowed money costs roughly <b>{d.fundingCost.toFixed(2)}%</b>{' '}
                against the <b>{s.hyYield.toFixed(2)}%</b> junk bonds pay. So PDI earns about <b>{d.carrySpread.toFixed(2)} percentage points</b> of
                profit on the ~{s.leverage}% of its assets bought with borrowed money.
              </p>
              <p className={`callout ${r.panicRateDrop ? 'bad' : s.trends.y2 === 'down' ? 'good' : s.trends.y2 === 'up' ? 'bad' : 'neutral'}`}>
                {r.panicRateDrop
                  ? 'Bottom line: PANIC DROP. Short-term rates are falling because investors are scared (high fear, falling stocks, wider spreads). Cheaper borrowing doesn’t make up for losses on PDI’s bonds: this is a flight to safety, not relief.'
                  : s.trends.y2 === 'down'
                  ? `Bottom line: HEALTHY PULLBACK. Short-term rates are easing with ${s.fed === 'easing' ? 'easing' : s.fed === 'pause' ? 'paused' : 'tightening'} Fed expectations and VIX at ${s.vix}. Cheaper borrowing boosts PDI’s profit without a credit scare.`
                  : s.trends.y2 === 'up'
                  ? 'Bottom line: FUNDING PRESSURE. Rising short-term rates make PDI’s borrowing more expensive, which cuts the income it earns and can hurt the payout and NAV.'
                  : 'Bottom line: BORROWING COSTS STEADY. Short-term rates aren’t moving much, so credit spreads and the value of PDI’s holdings are what matter right now.'}
              </p>
              <p className="muted">
                Long-term rates are {signed(d.curveBps, 0)} bp above short-term rates (yield curve {d.curveShape.toLowerCase()}). If that gap
                widens because short-term rates fall, it usually helps PDI (cheaper borrowing). If it widens because long-term rates
                rise, it usually hurts (bond values fall).
              </p>
            </div>

            </div>
            <div className="panel pad">
            <div className="mech">
              <h3><span className="num-tag">2</span> Junk-bond spread vs. total yield vs. stocks</h3>
              <p>
                The total yield on junk bonds (<b>{s.hyYield.toFixed(2)}%</b>) is two things added together: the safe
                government rate (~<b>{d.hyTsyComponent.toFixed(2)}%</b>, what Treasuries of similar length pay) plus the
                <b> spread</b> (<b>{s.oas.toFixed(2)}%</b>), the extra interest investors demand for the risk that the company
                won’t pay them back.
              </p>
              <div className="decomp">
                <div className="decomp-bar">
                  <div className="seg-tsy" style={{ width: `${tsyShare}%` }}>Treasury {d.hyTsyComponent.toFixed(2)}%</div>
                  <div className="seg-oas" style={{ width: `${100 - tsyShare}%` }}>OAS {s.oas.toFixed(2)}%</div>
                </div>
              </div>
              <p>
                That split matters. The total yield can fall because government rates dropped while the spread <i>widened</i>
                (investors getting more nervous, hidden inside a lower yield), or because the spread shrank (genuine relief).
                {s.trends.hyYield === 'down' && s.trends.oas === 'up' && ' That is the pattern right now: the yield drop is coming from Treasuries, not credit healing.'}
                {s.trends.hyYield === 'down' && s.trends.oas === 'down' && ' Right now both are falling, so credit is genuinely healing.'}
              </p>
              <p className={`callout ${r.oasRolling ? 'good' : s.trends.oas === 'up' ? 'bad' : 'neutral'}`}>
                {r.oasRolling
                  ? `Bottom line: spreads have narrowed for ${s.oasWeeks} weeks, with each bounce lower than the last. Credit markets often turn before stocks do, while stocks are still choppy${s.trends.equities !== 'up' ? ' (as they are now)' : ''}, which is why CEF prices can stabilize ahead of a broad equity recovery.`
                  : s.trends.oas === 'up'
                  ? 'Bottom line: spreads are still widening. Until they stop rising, any recovery in PDI’s price is fragile, even if stocks bounce.'
                  : `Bottom line: no confirmed turn in credit yet. The sign to look for is spreads staying below their recent high for 2–4+ weeks${s.oasLowerHighs ? '' : ', with each bounce lower than the last'}.`}
              </p>
              <p className="muted">
                Level context: about the {Math.round((longRunOasPct(s.oas) || 0) * 100)}th percentile of its range since 1997 (estimated). OAS {s.oas < 3 ? 'below 3% is historically tight, so upside comes mostly from carry, not compression' : s.oas < 4.5 ? 'between 3% and 4.5% is near long-run normal' : s.oas < 6.5 ? 'between 4.5% and 6.5% prices in meaningful stress, which leaves room to compress' : 'above 6.5% has historically coincided with recession-type stress'}.
              </p>
            </div>

            </div>
            <div className="panel pad">
            <div className="mech">
              <h3><span className="num-tag">3</span> Discount to NAV &amp; the monthly payout cushion</h3>
              <p>
                At a <b>{pct(d.premium)}</b> {d.premium < 0 ? 'discount' : 'premium'}, each $1.00 of PDI's portfolio costs{' '}
                <b>${(s.price / s.nav).toFixed(3)}</b>. The distribution is paid on shares, so buying below NAV lifts your yield from{' '}
                {pct(d.distYieldNav)} (on NAV) to <b>{pct(d.distYieldPrice)}</b> (on price).
              </p>
              <p>
                Because PDI borrows (~{s.leverage}% of its assets), a 1% move in what it owns moves NAV by about{' '}
                <b>{d.equityMultiplier.toFixed(2)}%</b>. If spreads tighten <i>and</i> the discount narrows, both effects stack
                on the price; in a sell-off they stack the other way.
              </p>
              <p className={`callout ${s.coverage >= 100 ? 'good' : s.coverage >= 90 ? 'neutral' : 'bad'}`}>
                Coverage at {s.coverage}%: {s.coverage >= 100
                  ? 'income is paying the distribution.'
                  : `the fund pays out more than it earns. The gap is covered from saved-up income (UNII), trading gains, or by handing back shareholders’ own money (return of capital), which shrinks NAV over time. A long-running shortfall raises the odds of a payout cut, and cuts usually push the share price down.`}
              </p>
              {r.taxLossSeason && (
                <p className="callout neutral">
                  Seasonal note: November–December tax-loss selling often pushes closed-end fund discounts wider for reasons unrelated
                  to fundamentals. That pressure tends to ease in January.
                </p>
              )}
            </div>
            </div>
          </div>
        </section>

        {/* DATA */}
        <section id="data" className="section">
          <SectionHead eyebrow="Data" title="Live feed and quick updates" text="Market numbers arrive automatically every weekday. You can also type in news as it happens." plain="Where every number comes from and when it last updated. A green dot means the source updated normally; amber means a source failed today and the last good value is being used. You can also type a news headline to update the numbers yourself." />
          <div className="panel pad">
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
                    <span key={k} className={`src ${v.ok ? (v.stale ? 'stale' : 'ok') : 'miss'}`} title={v.ok ? `${v.source}, last ${v.last}` : `${v.source}: ${v.error}`}>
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
          </div>
          <div className="panel pad quick">
            <h3 className="panel-title">Quick update</h3>
            <p className="intro">Optional. Type a change you read in the news and the matching inputs update, for example "HY OAS jumped 20 bps, 2Y is 4.60".</p>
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
          </div>
          {liveStatus === 'ok' && liveData && !liveData.sample && <div className="panel pad"><QualityMonitor data={liveData} s={s} /></div>}
        </section>

        {/* INPUTS */}
        <section id="inputs" className="section">
          <SectionHead eyebrow="Inputs" title="Fine-tune the numbers" text="Most of these fill in automatically (marked live). Distribution, coverage and leverage come from PIMCO's monthly reports." plain="The raw numbers behind everything on the page. Most fill in automatically (marked live). You only need to change the three PIMCO figures (monthly payout, coverage and leverage) when PIMCO publishes new ones." />
          <div className="inputs-grid">
          <Card kicker="Inputs" title="PDI fund" intro="Facts about the fund itself. Price and NAV fill in automatically; the rest you can update from PIMCO's monthly reports.">
            <NumInput label="Market price" hint="What one share costs on the stock market today." live={lv('price')} unit="$" value={s.price} onChange={set('price')} min={5} max={30} step={0.01} />
            <NumInput label="NAV" hint="Net asset value: what PDI's holdings are actually worth, per share." live={lv('nav')} unit="$" value={s.nav} onChange={set('nav')} min={5} max={30} step={0.01} />
            <NumInput label="Monthly distribution" hint="Cash PDI pays per share each month. Check PIMCO's site; this one is not automatic." unit="$" value={s.monthlyDist} onChange={set('monthlyDist')} min={0} max={0.5} step={0.0005} />
            <NumInput label="Distribution coverage" unit="%" value={s.coverage} onChange={set('coverage')} min={50} max={150} step={1} hint="Net investment income ÷ distributions, from PIMCO's monthly UNII report (use the fiscal-year-to-date figure). Latest: 70.4% as of Sep 30, 2026." />
            <NumInput label="Effective leverage" unit="%" value={s.leverage} onChange={set('leverage')} min={0} max={60} step={0.1} hint="Latest: about 36.6% of total managed assets (CEFConnect, Dec 18, 2026). Check PIMCO’s monthly fact sheet." />
            <div className="two">
              <NumInput label="Usual premium or discount" hint="PDI's usual price vs NAV over the years." unit="%" value={s.histMeanPrem} onChange={set('histMeanPrem')} min={-15} max={20} step={0.1} />
              <NumInput label="How much it usually swings" hint="How much that usually swings." unit="pts" value={s.histStdPrem} onChange={set('histStdPrem')} min={0.5} max={15} step={0.1} />
            </div>
          </Card>

          <Card kicker="Inputs" title="Credit" intro="How nervous lenders are about riskier companies. PDI owns a lot of this kind of debt, so these numbers matter most.">
            <NumInput label="Junk-bond spread (ICE BofA HY OAS)" live={lv('oas')} unit="%" value={s.oas} onChange={set('oas')} min={2} max={12} step={0.01} hint="Extra yield investors demand to lend to riskier companies. Rising = fear (bad for PDI); falling = confidence (good)." />
            <NumInput label="Junk-bond total yield (ICE BofA)" hint="Total yield on junk bonds = Treasury yield + OAS. Higher usually means bond prices fell." live={lv('hyYield')} unit="%" value={s.hyYield} onChange={set('hyYield')} min={3} max={16} step={0.01} />
            <NumInput label="Weeks the spread trend has lasted" hint="Turns usually need 3+ weeks to be trusted." live={lv('oasWeeks')} unit="wks" value={s.oasWeeks} onChange={set('oasWeeks')} min={0} max={12} step={1} />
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
            <NumInput label="Funding spread over SOFR (assumption)" unit="%" value={s.repoSpread} onChange={set('repoSpread')} min={0} max={2} step={0.05} />
          </Card>

          <Card kicker="Inputs" title="Multi-week trend direction (2–4+ weeks)" intro="Which way each number has been heading over the last month. Green buttons are good for PDI, red are bad.">
            <p className="note">{applied.length ? 'Set automatically from the 4-week change in the data feed. You can still override them.' : 'Set these from what you see on a weekly chart, not one or two days of moves.'}</p>
            <TrendPicker metric="oas" label="Junk-bond spread" value={s.trends.oas} onChange={setTrend('oas')} />
            <TrendPicker metric="hyYield" label="Junk-bond total yield" value={s.trends.hyYield} onChange={setTrend('hyYield')} />
            <TrendPicker metric="y2" label="2Y Treasury" value={s.trends.y2} onChange={setTrend('y2')} />
            <TrendPicker metric="y10" label="10Y Treasury" value={s.trends.y10} onChange={setTrend('y10')} />
            <TrendPicker metric="discount" label="PDI discount" value={s.trends.discount} onChange={setTrend('discount')} />
            <TrendPicker metric="nav" label="PDI NAV" value={s.trends.nav} onChange={setTrend('nav')} />
            <TrendPicker metric="equities" label="Equities (S&P 500)" value={s.trends.equities} onChange={setTrend('equities')} />
          </Card>
          </div>
        </section>

        {/* HISTORY */}
        <section id="history" className="section">
          <SectionHead eyebrow="Tracking" title="Market diary" text="Every trading day of the key numbers, rebuilt automatically from the data feed, plus any snapshots you save yourself." plain="A day-by-day record of the numbers that matter most for PDI, so you can see how things changed over weeks and months. Pick a period and whether you want every day or one row per week. Green numbers moved in a direction that’s good for PDI, red ones in a bad direction. The column guide explains every column." />
          <div className="panel pad">
            <Diary data={liveData} s={s} />
          </div>
          <div className="panel pad" style={{ marginTop: 16 }}>
            <h3 className="panel-title">Your saved snapshots</h3>
            <p className="intro">Snapshots record exactly what this page showed at a moment, including any numbers you typed in yourself. They are stored only in this browser.</p>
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
              <p className="note">No saved snapshots yet. Press “Save snapshot” to keep a copy of what the page shows right now, including anything you typed in. The column meanings are the same as in the market diary above.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th><th>Price</th><th>NAV</th><th>Discount / premium</th><th>Junk spread</th><th>Junk yield</th><th>2-yr rate</th><th>10-yr rate</th><th>VIX</th><th>Regime</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...history].reverse().map((h, i) => (
                      <tr key={h.t}>
                        <td>{new Date(h.t).toLocaleDateString()}</td>
                        <td>${h.price.toFixed(2)}</td>
                        <td>${h.nav.toFixed(2)}</td>
                        <td>{pct(h.premium, 1)}</td>
                        <td>{h.oas.toFixed(2)}%</td>
                        <td>{h.hyYield.toFixed(2)}%</td>
                        <td>{h.y2.toFixed(2)}%</td>
                        <td>{h.y10.toFixed(2)}%</td>
                        <td>{(+h.vix).toFixed(1)}</td>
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
          </div>
        </section>

        {/* LEARN */}
        <section id="learn" className="section">
          <SectionHead eyebrow="Learn" title="Key terms in plain English" plain="Every technical word on this site, explained. You can also tap any word with a dotted underline anywhere on the page." />
          <div className="glossary-grid">
            {[...new Map([...GLOSSARY.map(([t, g]) => [t.toLowerCase().split(' (')[0], [t, g]]), ...TERMS.map(([, t, g]) => [t.toLowerCase().split(' (')[0], [t, g]])]).values()]
              .sort((a, b) => a[0].localeCompare(b[0]))
              .map(([t, g]) => (
                <div className="panel term nogloss" key={t}><dt>{t}</dt><dd>{g}</dd></div>
              ))}
          </div>
        </section>

      <footer className="disclaimer">
        <b>Independent research dashboard.</b> PDI Tracker is not affiliated with or endorsed by PIMCO. It is for education and
        research only and is not individualized investment, tax or legal advice. Scores, calls, outlooks and scenarios are model
        estimates, not guaranteed outcomes, and its predictive accuracy has not yet been demonstrated on live data: see the{' '}
        <a href="#record">Track record</a>. “Confidence” measures how complete and consistent the evidence is, not the chance of
        being right. Data comes from free public sources that can be late, revised or wrong; every figure shows its source and
        date, and hand-entered fund figures should be checked against PIMCO’s own documents. Past performance, real or tested,
        does not guarantee future results. Consider speaking with a licensed financial professional before investing.
      </footer>
      </main>
    </div>
  );
}

function SectionHead({ eyebrow, title, text, plain }) {
  return (
    <div className="section-head">
      <div className="eyebrow">{eyebrow}</div>
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {plain && <div className="plain-box"><span>In plain English</span><p>{plain}</p></div>}
    </div>
  );
}

const C_PRICE = '#257de0';
const C_NAV = '#f47230';
const NAV = [['overview', 'Overview'], ['bottom', 'Bottom'], ['intel', 'Agents'], ['record', 'Track record'], ['turnaround', 'Turnaround'], ['quant', 'Sizing'], ['holdings', 'Holdings'], ['outlook', 'Outlook'], ['whatif', 'What-if'], ['signals', 'Signals'], ['mechanics', 'How it works'], ['data', 'Data'], ['inputs', 'Inputs'], ['history', 'Diary'], ['learn', 'Learn']];
const METRICS = [
  { key: 'oas', label: 'Junk-bond spread', cap: 'Extra interest risky borrowers pay · lower is better', goodDown: true, bp: true, fmt: (v) => `${v.toFixed(2)}%` },
  { key: 'hyYield', label: 'Junk-bond total yield', cap: 'Treasury rate + spread · lower is better', goodDown: true, bp: true, fmt: (v) => `${v.toFixed(2)}%` },
  { key: 'y2', label: '2-Year Treasury', cap: 'Where markets see short rates heading', goodDown: true, bp: true, fmt: (v) => `${v.toFixed(2)}%` },
  { key: 'y10', label: '10-Year Treasury', cap: 'Long-term rate', goodDown: true, bp: true, fmt: (v) => `${v.toFixed(2)}%` },
  { key: 'vix', label: 'VIX', cap: 'Fear gauge · under 20 is calm', goodDown: true, bp: false, fmt: (v) => v.toFixed(1) },
];

function change4w(ser) {
  if (!ser || ser.length < 2) return null;
  const last = ser[ser.length - 1];
  const cutoff = new Date(last[0] + 'T00:00:00Z').getTime() - 28 * 864e5;
  for (let i = ser.length - 1; i >= 0; i--) if (new Date(ser[i][0] + 'T00:00:00Z').getTime() <= cutoff) return last[1] - ser[i][1];
  return null;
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

const SOURCE_NAMES = {
  oas: 'HY OAS', hyYield: 'HY yield', y2: '2Y', y10: '10Y', ff: 'Fed funds', vix: 'VIX', spx: 'S&P 500', price: 'PDI price', nav: 'PDI NAV',
  ccc: 'CCC spread', bb: 'BB spread', stlfsi: 'St. Louis stress', nfci: 'Chicago conditions', sloos: 'Bank lending', delinq: 'Business delinquencies',
  hyg: 'HYG', vix3m: 'VIX3M', bkln: 'BKLN loans', homePx: 'Home prices', mort30: 'Mortgage rate', mortDq: 'Mortgage delinquencies',
  creDq: 'CRE delinquencies', cardDq: 'Card delinquencies', consDq: 'Consumer delinquencies', emOas: 'EM spread', usd: 'U.S. dollar', sofr: 'SOFR',
};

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

export default function App() {
  const tree = AppInner();
  return <><Gloss>{tree}</Gloss><GlossTip /></>;
}
