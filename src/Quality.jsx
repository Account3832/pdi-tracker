import React from 'react';
import { figureStatus, KEY_FIGURES } from './agents/helpers.js';
import { FUND_FACTS, daysSince } from './agents/facts.js';
import { Gloss } from './Jargon.jsx';

// ---------------------------------------------------------------------------
// Data-quality labels: where a number came from, the date it applies to, and
// whether it was checked against a second source.
// ---------------------------------------------------------------------------
const STATUS_LABEL = {
  verified: 'Verified', consistent: 'Checked', 'single source': 'Single source', stale: 'Stale', conflict: 'Conflict', abnormal: 'Unusual move', failed: 'Missing', manual: 'Hand-entered', calculated: 'Calculated',
};
const STATUS_TONE = { verified: 'good', consistent: 'good', 'single source': 'neutral', stale: 'warn', conflict: 'bad', abnormal: 'warn', failed: 'bad', manual: 'neutral', calculated: 'neutral' };
const SHORT_SRC = (s = '') => s.replace(/\s*\(failed today.*$/, '').replace(/^FRED .*/, 'FRED').replace(/^Yahoo Finance \((XPDIX).*/, 'Yahoo (XPDIX)').replace(/^Yahoo Finance.*/, 'Yahoo Finance').replace(/^US Treasury.*/, 'US Treasury');
const fmtD = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—');

export function qualityOf(data) {
  return data ? { sources: data.sources, checks: data.checks, anomalies: data.anomalies, generatedAt: data.generatedAt } : null;
}

// Small "source · date · status" line under a figure
export function SourceTag({ data, k, manual, calc }) {
  if (manual) {
    return <span className="src-tag"><span className="st-dot t-neutral" />{manual.source} · {fmtD(manual.asOf)} · Hand-entered</span>;
  }
  if (calc) return <span className="src-tag"><span className="st-dot t-neutral" />Calculated from {calc}</span>;
  if (!data?.sources?.[k]) return null;
  const st = figureStatus(qualityOf(data), k);
  return (
    <span className="src-tag" title={st.note}>
      <span className={`st-dot t-${STATUS_TONE[st.status]}`} />
      {SHORT_SRC(data.sources[k].source)} · {fmtD(data.sources[k].last)} · {STATUS_LABEL[st.status]}
    </span>
  );
}

// Banner shown at the top of the page if any key figure is stale, missing or in conflict
export function DataBanner({ data }) {
  if (!data || data.sample) return null;
  const q = qualityOf(data);
  const bad = Object.keys(KEY_FIGURES).map((k) => [k, figureStatus(q, k)]).filter(([, s]) => ['stale', 'failed', 'conflict', 'abnormal'].includes(s.status));
  if (!bad.length) return null;
  return (
    <div className="data-banner" role="status">
      <b>Data notice:</b> {bad.map(([k, s]) => `${KEY_FIGURES[k]} (${STATUS_LABEL[s.status].toLowerCase()}: ${s.note})`).join('; ')}. Conclusions that use these figures carry less weight. <a href="#data">See the data-quality monitor</a>.
    </div>
  );
}

function QualityInner({ data, s }) {
  if (!data?.sources) return null;
  const q = qualityOf(data);
  const rows = Object.entries(KEY_FIGURES).map(([k, label]) => {
    const src = data.sources[k] || {}, st = figureStatus(q, k), chk = data.checks?.[k];
    return { k, label, value: data.series?.[k]?.at(-1)?.[1], obs: src.last, source: src.source, retrieved: src.retrievedAt, st, chk };
  });
  const manual = [
    { label: 'Monthly distribution', value: `$${(s?.monthlyDist ?? 0.2205).toFixed(4)}`, source: 'PIMCO announcements (entered by hand)', asOf: null, note: 'Change it in Inputs when PIMCO announces a new amount.' },
    { label: 'Distribution coverage', value: `${FUND_FACTS.unii.coverageFytd}%`, source: FUND_FACTS.unii.source, asOf: FUND_FACTS.unii.asOf, limit: 45 },
    { label: 'Return of capital (FY2026)', value: `$${FUND_FACTS.fiscalYear.roc.toFixed(2)} of $${FUND_FACTS.fiscalYear.totalDist.toFixed(2)}`, source: FUND_FACTS.fiscalYear.source, asOf: FUND_FACTS.fiscalYear.asOf, limit: 400 },
    { label: 'Leverage', value: `${FUND_FACTS.leverage.value}%`, source: FUND_FACTS.leverage.source, asOf: FUND_FACTS.leverage.asOf, limit: 45 },
    { label: 'Holdings mix', value: 'See Holdings', source: FUND_FACTS.allocation.source, asOf: FUND_FACTS.allocation.asOf, limit: 200 },
  ];
  const tNow = data.generatedAt ? new Date(data.generatedAt).getTime() : Date.now();
  const counts = rows.reduce((m, r) => ((m[r.st.status] = (m[r.st.status] || 0) + 1), m), {});
  return (
    <div className="dq">
      <h3 className="panel-title">Data-quality monitor</h3>
      <p className="intro">Every key figure, where it came from, the date it applies to, when it was downloaded, and whether a second independent source agrees. Nothing is silently carried over: if a download fails, the figure is marked stale and keeps its original date.</p>
      <div className="dq-counts">
        {['verified', 'consistent', 'single source', 'stale', 'conflict', 'abnormal', 'failed'].filter((k) => counts[k]).map((k) => <span key={k} className={`chip c-${STATUS_TONE[k]}`}>{counts[k]} {STATUS_LABEL[k].toLowerCase()}</span>)}
      </div>
      <div className="table-scroll">
        <table className="ai-table">
          <thead><tr><th>Figure</th><th>Value</th><th>Applies to</th><th>Source</th><th>Downloaded</th><th>Status</th><th>Check</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.k}>
                <td>{r.label}</td>
                <td>{r.value != null ? r.value.toFixed(r.k === 'vix' ? 1 : 2) : '—'}</td>
                <td>{fmtD(r.obs)}</td>
                <td>{SHORT_SRC(r.source)}</td>
                <td>{r.retrieved ? new Date(r.retrieved).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'}</td>
                <td><span className={`chip c-${STATUS_TONE[r.st.status]}`}>{STATUS_LABEL[r.st.status]}</span></td>
                <td className="muted">{r.chk?.ours != null ? `${r.chk.with}: ${r.chk.theirs} on ${fmtD(r.chk.date)} (difference ${r.chk.diff}${r.chk.unit === '%' ? '%' : ''})` : r.st.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h4 className="dq-sub">Hand-entered figures from PIMCO documents</h4>
      <div className="table-scroll">
        <table className="ai-table">
          <thead><tr><th>Figure</th><th>Value</th><th>As of</th><th>Source</th><th>Status</th></tr></thead>
          <tbody>
            {manual.map((m) => {
              const age = m.asOf ? daysSince(m.asOf, tNow) : null;
              const due = m.limit && age > m.limit;
              return (
                <tr key={m.label}>
                  <td>{m.label}</td><td>{m.value}</td><td>{m.asOf ? `${fmtD(m.asOf)} (${age} days ago)` : '—'}</td><td className="muted">{m.source}</td>
                  <td><span className={`chip c-${due ? 'warn' : 'neutral'}`}>{due ? 'Due for update' : 'Hand-entered'}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Status meanings: <b>Verified</b> = matches an independent second source (US Treasury for rates, Stooq for PDI’s price, Yahoo for VIX). <b>Checked</b> = passes an internal consistency test. <b>Single source</b> = only one free source exists (for example PDI’s NAV and the junk spread). <b>Stale</b> = not updated on the latest market day. <b>Conflict</b> = sources disagree. <b>Unusual move</b> = a one-day change far larger than normal, which may be real or an error. A permanent download log is kept on the project’s <code>data</code> branch.
      </p>
    </div>
  );
}

export function QualityMonitor(props) {
  return <Gloss>{QualityInner(props)}</Gloss>;
}
