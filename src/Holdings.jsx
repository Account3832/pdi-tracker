import React, { useMemo } from 'react';
import { Gloss, Defs } from './Jargon.jsx';
import { turnaround } from './turnaround.js';

// PIMCO Dynamic Income Fund annual report (Form N-CSR), allocation as of June 30, 2026.
// % of investments at value; excludes securities sold short and derivatives.
const AS_OF = 'June 30, 2026';
const SOURCE_URL = 'https://www.sec.gov/Archives/edgar/data/0001510599/000119312526382436/d116242dncsr.htm';
const SLICES = [
  { key: 'mbs', name: 'Non-agency mortgage bonds', pct: 25.5, plain: 'Home-loan bonds with no government guarantee. PIMCO’s specialty.', signals: ['homePrices', 'mortRates', 'mortDelinq'] },
  { key: 'loans', name: 'Loans', pct: 23.5, plain: 'Floating-rate loans to companies, including some private loans.', signals: ['loans', 'defaults'] },
  { key: 'corp', name: 'Corporate bonds', pct: 17.0, plain: 'Mostly junk-rated company bonds.', signals: ['oasMomentum', 'oasPeak', 'quality', 'demand', 'distress'] },
  { key: 'abs', name: 'Asset-backed bonds', pct: 10.0, plain: 'Backed by consumer, auto and other loans.', signals: ['consumer'] },
  { key: 'cash', name: 'Short-term instruments', pct: 9.8, plain: 'Cash-like holdings used to run the fund.', signals: [], fixed: 'Low risk' },
  { key: 'sov', name: 'Government bonds', pct: 6.0, plain: 'Mainly emerging-market government debt.', signals: ['em', 'dollar'] },
  { key: 'pref', name: 'Preferred securities', pct: 3.6, plain: 'Hybrids between bonds and stocks.', signals: [], fixed: 'Not tracked' },
  { key: 'eq', name: 'Common stocks', pct: 2.9, plain: 'Usually received when a borrower restructures.', signals: ['__equities'] },
  { key: 'other', name: 'Other', pct: 1.7, plain: '', signals: [], fixed: 'Not tracked' },
];
const CRE = { key: 'cre', name: 'Commercial real estate', plain: 'Held inside the mortgage and asset-backed buckets; a top contributor last year.', signals: ['creDelinq'] };

function status(states) {
  if (!states.length) return null;
  const avg = states.reduce((a, b) => a + b, 0) / states.length;
  if (avg > 0.33) return { key: 'up', label: 'Improving' };
  if (avg < -0.33) return { key: 'down', label: 'Worsening' };
  return { key: 'mixed', label: 'Mixed / steady' };
}

function HoldingsInner({ data, s }) {
  const t = useMemo(() => (data ? turnaround(data) : null), [data]);
  const byKey = useMemo(() => Object.fromEntries((t?.signals || []).map((x) => [x.key, x])), [t]);
  const eqState = s.trends.equities === 'up' ? 1 : s.trends.equities === 'down' ? -1 : 0;

  const rowFor = (sl) => {
    const sigs = sl.signals.map((k) => (k === '__equities' ? { name: 'S&P 500 trend', result: { state: eqState } } : byKey[k])).filter(Boolean);
    const states = sigs.filter((x) => x.result).map((x) => x.result.state);
    return { ...sl, sigs, st: status(states) };
  };
  const rows = SLICES.map(rowFor);
  const cre = rowFor(CRE);
  const max = Math.max(...SLICES.map((x) => x.pct));
  const tracked = rows.filter((r) => r.st);
  const share = (k) => tracked.filter((r) => r.st.key === k).reduce((a, r) => a + r.pct, 0);

  return (
    <div className="panel pad holdings">
      <div className="hold-summary">
        <div><b className="pos">{share('up').toFixed(0)}%</b><span>of PDI is in slices that are improving</span></div>
        <div><b>{share('mixed').toFixed(0)}%</b><span>mixed or steady</span></div>
        <div><b className="neg">{share('down').toFixed(0)}%</b><span>worsening</span></div>
      </div>
      <ul className="hold-list">
        {[...rows.slice(0, 4), cre, ...rows.slice(4)].map((r) => (
          <li key={r.key} className={r.key === 'cre' ? 'sub' : ''}>
            <div className="hold-top">
              <div className="hold-name"><b>{r.name}</b><span>{r.plain}</span></div>
              <div className="hold-pct">{r.pct != null ? `${r.pct.toFixed(1)}%` : 'within above'}</div>
              <span className={`hold-st ${r.st ? r.st.key : 'na'}`}>{r.st ? r.st.label : r.fixed || 'No data'}</span>
            </div>
            {r.pct != null && <div className="hold-bar"><span style={{ width: `${(r.pct / max) * 100}%` }} /></div>}
            {r.sigs.length > 0 && (
              <div className="hold-sigs">
                {r.sigs.map((x) => (
                  <span key={x.name} className={x.result ? (x.result.state > 0 ? 'up' : x.result.state < 0 ? 'down' : 'flat') : 'na'}>
                    {x.result ? (x.result.state > 0 ? '+' : x.result.state < 0 ? '−' : '·') : '?'} {x.name}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Defs texts={[...rows, cre].flatMap((r) => [r.name, r.plain, ...r.sigs.map((x) => x.name)])} />
      <p className="muted small">
        Source: <a href={SOURCE_URL} target="_blank" rel="noreferrer">PIMCO Dynamic Income Fund annual report</a>, allocation as of {AS_OF} (% of investments at value; excludes derivatives and short positions, which PIMCO uses to manage interest-rate risk, so there are almost no Treasuries listed). The mix changes over time; PIMCO updates it in each semiannual report. Effective leverage was about 36.6% (CEFConnect, Dec 18, 2026).
      </p>
    </div>
  );
}

export default function Holdings(props) {
  return <Gloss>{HoldingsInner(props)}</Gloss>;
}
