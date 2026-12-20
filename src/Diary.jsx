import React, { useMemo, useState } from 'react';
import { autoFromData, derive, classify } from './engine.js';
import { turnaround } from './turnaround.js';
import { Gloss } from './Jargon.jsx';

// ---------------------------------------------------------------------------
// Market diary: one row per trading day (or week), rebuilt from the data feed,
// so the table is full from day one. Each row's regime is recalculated using
// only data available on that date.
// ---------------------------------------------------------------------------
export const COLUMNS = [
  { key: 'price', head: 'Price', unit: '$', fmt: (v) => `$${v.toFixed(2)}`, goodUp: true,
    what: 'What one PDI share cost on the stock market at the close that day.',
    read: 'Higher is better for current holders.' },
  { key: 'nav', head: 'NAV', fmt: (v) => `$${v.toFixed(2)}`, goodUp: true,
    what: 'Net asset value: what everything PDI owns was worth per share that day.',
    read: 'It drops by the payout amount each month on the ex-date, so a small monthly dip is normal.' },
  { key: 'premium', head: 'Discount / premium', fmt: (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`, goodUp: true,
    what: 'How far the price was from NAV. −6% means shares cost 6% less than the holdings were worth (a discount); +5% means 5% more (a premium).',
    read: 'A discount shrinking (number rising toward 0) usually means buyers are coming back.' },
  { key: 'oas', head: 'Junk spread', fmt: (v) => `${v.toFixed(2)}%`, goodUp: false,
    what: 'Extra interest junk-bond borrowers paid over the US government (ICE BofA HY OAS). The single biggest driver of PDI.',
    read: 'Lower is better. Rising means lenders are nervous; falling means they are relaxed. Around 3–4.5% is normal, 6%+ is stressed.' },
  { key: 'hyYield', head: 'Junk yield', fmt: (v) => `${v.toFixed(2)}%`, goodUp: false,
    what: 'Total interest rate on junk bonds: the government rate plus the junk spread.',
    read: 'Lower usually means bond prices rose. Compare with the spread to see whether a move came from fear or from government rates.' },
  { key: 'y2', head: '2-yr rate', fmt: (v) => `${v.toFixed(2)}%`, goodUp: false,
    what: 'Interest rate on 2-year US government bonds. It shows where markets expect the Fed’s rate to go, which sets PDI’s borrowing cost.',
    read: 'Lower is generally better for PDI (cheaper borrowing), unless it is falling because of a panic.' },
  { key: 'y10', head: '10-yr rate', fmt: (v) => `${v.toFixed(2)}%`, goodUp: false,
    what: 'Interest rate on 10-year US government bonds, the long-term benchmark.',
    read: 'Lower is generally better for PDI, because bond values rise when long-term rates fall.' },
  { key: 'vix', head: 'VIX', fmt: (v) => v.toFixed(1), goodUp: false,
    what: 'The stock market’s “fear gauge”, based on options prices.',
    read: 'Under 20 = calm, 20–30 = nervous, over 30 = panic.' },
  { key: 'turn', head: 'Turnaround', fmt: (v) => `${v}`, goodUp: true,
    what: 'This site’s 0–100 Turnaround score for that day (see the Turnaround section).',
    read: 'Under 30 = still getting worse, 45–55 = balanced, over 70 = clearly improving.' },
  { key: 'regime', head: 'Regime',
    what: 'This site’s overall label for that day, worked out only from data available then.',
    read: 'Bearish = conditions getting worse for PDI. Mixed = unclear or bottoming. Constructive = improving.' },
];

const RANGES = { '1M': 31, '3M': 92, '6M': 183, '1Y': 366 };
const lastOnOrBefore = (rows, d) => {
  if (!rows?.length) return null;
  let lo = 0, hi = rows.length - 1, ans = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (rows[m][0] <= d) { ans = rows[m]; lo = m + 1; } else hi = m - 1; }
  return ans;
};

function buildRows(data, s, range, freq) {
  const S = data?.series || {};
  if (!S.price?.length) return [];
  const end = S.price.at(-1)[0];
  const start = new Date(new Date(end + 'T00:00:00Z').getTime() - RANGES[range] * 864e5).toISOString().slice(0, 10);
  let dates = S.price.map((r) => r[0]).filter((d) => d >= start);
  if (freq === 'weekly') dates = dates.filter((d, i) => i === dates.length - 1 || new Date(dates[i + 1] + 'T00:00:00Z').getUTCDay() <= new Date(d + 'T00:00:00Z').getUTCDay());
  const tScores = new Map((turnaround(data).history || []).map((h) => [h.d, h.score]));
  return dates.map((d) => {
    const row = { d };
    for (const k of ['price', 'nav', 'oas', 'hyYield', 'y2', 'y10', 'vix']) { const o = lastOnOrBefore(S[k], d); row[k] = o ? o[1] : null; }
    row.premium = row.price && row.nav ? (row.price / row.nav - 1) * 100 : null;
    row.turn = tScores.get(d) ?? null;
    // Regime as of that date: only data published up to then
    const cut = { series: Object.fromEntries(Object.entries(S).map(([k, v]) => [k, Array.isArray(v) ? v.filter((r) => r[0] <= d) : v])) };
    try {
      const st = autoFromData(cut, s).next;
      const rg = classify(st, derive(st), new Date(d + 'T12:00:00Z')).regime;
      row.regime = rg.name; row.regimeKey = rg.key;
    } catch { row.regime = '—'; row.regimeKey = ''; }
    return row;
  }).reverse();
}

function toCsv(rows) {
  const head = ['Date', ...COLUMNS.map((c) => c.head)];
  const lines = rows.map((r) => [r.d, ...COLUMNS.map((c) => (c.key === 'regime' ? r.regime : r[c.key] == null ? '' : typeof r[c.key] === 'number' ? r[c.key].toFixed(c.key === 'premium' ? 2 : 3) : r[c.key]))].join(','));
  return [head.join(','), ...lines].join('\n');
}

function DiaryInner({ data, s }) {
  const [range, setRange] = useState('3M');
  const [freq, setFreq] = useState('daily');
  const [showKey, setShowKey] = useState(true);
  const rows = useMemo(() => buildRows(data, s, range, freq), [data, range, freq, s.leverage, s.coverage, s.monthlyDist, s.repoSpread]);
  if (!rows.length) return <p className="note">The diary fills in once the data feed has loaded.</p>;
  const dl = () => {
    const blob = new Blob([toCsv(rows)], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pdi-diary-${range}-${freq}.csv`; a.click();
  };
  return (
    <div>
      <div className="diary-controls">
        <div className="seg-tabs" role="tablist" aria-label="Period">
          {Object.keys(RANGES).map((k) => <button key={k} role="tab" aria-selected={range === k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{k}</button>)}
        </div>
        <div className="seg-tabs" role="tablist" aria-label="Frequency">
          {[['daily', 'Every day'], ['weekly', 'Weekly']].map(([k, l]) => <button key={k} role="tab" aria-selected={freq === k} className={freq === k ? 'on' : ''} onClick={() => setFreq(k)}>{l}</button>)}
        </div>
        <button onClick={dl}>Download CSV</button>
        <button className="link-btn" onClick={() => setShowKey(!showKey)}>{showKey ? 'Hide' : 'Show'} column guide</button>
      </div>
      {showKey && (
        <div className="diary-key">
          <p className="small"><b>How to read the table:</b> newest day at the top. Each number is green if it moved in a direction that’s good for PDI since the row below, red if bad. Grey means little change.</p>
          <dl>
            {COLUMNS.map((c) => <div key={c.key}><dt>{c.head}</dt><dd>{c.what} <em>{c.read}</em></dd></div>)}
          </dl>
        </div>
      )}
      <p className="muted small">{rows.length} {freq === 'daily' ? 'trading days' : 'weeks'} shown, built from the live data feed.</p>
      <div className="table-wrap diary-table">
        <table>
          <thead><tr><th>Date</th>{COLUMNS.map((c) => <th key={c.key} title={`${c.what} ${c.read}`}>{c.head}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const prev = rows[i + 1];
              return (
                <tr key={r.d}>
                  <td>{new Date(r.d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</td>
                  {COLUMNS.map((c) => {
                    if (c.key === 'regime') return <td key={c.key}><span className={`pill ${r.regimeKey}`}>{r.regime.split(' / ')[0]}</span></td>;
                    const v = r[c.key];
                    if (v == null) return <td key={c.key} className="muted">—</td>;
                    let cls = '';
                    if (prev && prev[c.key] != null) {
                      const ch = v - prev[c.key];
                      const th = { price: 0.02, nav: 0.02, premium: 0.2, oas: 0.02, hyYield: 0.02, y2: 0.02, y10: 0.02, vix: 0.3, turn: 1 }[c.key] || 0;
                      if (Math.abs(ch) > th) cls = (ch > 0) === c.goodUp ? 'pos' : 'neg';
                    }
                    return <td key={c.key} className={cls}>{c.fmt(v)}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Diary(props) {
  return <Gloss>{DiaryInner(props)}</Gloss>;
}
