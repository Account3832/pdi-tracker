import React from 'react';
import { Gloss } from './Jargon.jsx';
import { whatIf, WHATIF_DEFAULTS, WHATIF_PRESETS } from './engine.js';

const money = (v) => `${v < 0 ? '−' : '+'}$${Math.abs(v).toFixed(2)}`;
const pc = (v, dp = 1) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(dp)}%`;
const bp = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(Math.round(v))} bp`;

function LevelSliderInner({ label, now, delta, onDelta, min, max, disabled, hint, explain }) {
  const level = now + delta / 100;
  return (
    <div className={`wi-slider ${disabled ? 'off' : ''}`}>
      <div className="wi-row">
        <span className="wi-label">{label}{explain && <small className="wi-explain">{explain}</small>}</span>
        <span className="wi-level">
          <input
            type="number"
            step="0.01"
            value={level.toFixed(2)}
            disabled={disabled}
            onChange={(e) => onDelta(Math.round((parseFloat(e.target.value || 0) - now) * 100))}
          />
          %
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={5}
        value={Math.max(min, Math.min(max, delta))}
        disabled={disabled}
        onChange={(e) => onDelta(parseInt(e.target.value, 10))}
      />
      <div className="wi-scale"><span className="down">◀ lower = better for PDI</span><span className="up">higher = worse for PDI ▶</span></div>
      <div className="wi-sub">
        <span>Today: {now.toFixed(2)}%</span>
        <span className={delta > 0 ? 'up' : delta < 0 ? 'down' : ''}>
          {delta === 0 ? 'no change' : `${delta > 0 ? 'up' : 'down'} ${Math.abs(Math.round(delta))} bp (${(Math.abs(delta) / 100).toFixed(2)}%)`}
        </span>
      </div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function WhatIfInner({ s, d, onChange }) {
  const w = { ...WHATIF_DEFAULTS, ...(s.whatif || {}) };
  const r = whatIf(s, d, w);
  const set = (patch) => onChange({ ...w, ...patch });

  const parts = [
    { k: 'Credit spreads (OAS)', v: r.spread$ },
    { k: 'Treasury yields', v: r.rate$ },
    { k: 'Discount change', v: r.disc$ },
  ];
  const maxAbs = Math.max(0.01, ...parts.map((p) => Math.abs(p.v)));
  const changed = [];
  if (w.dOas) changed.push(`credit spreads ${w.dOas > 0 ? 'widen' : 'narrow'} to ${r.levels.oas.toFixed(2)}%`);
  if (w.d2) changed.push(`the 2Y ${w.d2 > 0 ? 'rises' : 'falls'} to ${r.levels.y2.toFixed(2)}%`);
  if (w.d10) changed.push(`the 10Y ${w.d10 > 0 ? 'rises' : 'falls'} to ${r.levels.y10.toFixed(2)}%`);
  if (!w.linked && w.dHy) changed.push(`the HY yield moves to ${r.levels.hyYield.toFixed(2)}%`);
  const list = changed.length > 1 ? `${changed.slice(0, -1).join(', ')} and ${changed.at(-1)}` : changed[0];
  const summary = changed.length
    ? `In plain English: if ${list}, PDI could ${r.dPrice >= 0 ? 'rise' : 'fall'} to about $${r.newPrice.toFixed(2)}.`
    : 'Nothing changed yet. Move a slider or pick a scenario to see the effect.';
  const tone = r.dPrice > 0.005 ? 'good' : r.dPrice < -0.005 ? 'bad' : 'neutral';

  return (
    <section className="card whatif">
      <div className="kicker">What-if</div>
      <h2>Move the market, see PDI's price</h2>
      <p className="note">
        <b>How to use:</b> drag a slider (or type a number) to imagine where that rate could go. The box on the right
        shows what PDI's share price might be if that happened. Or click a ready-made scenario below.
        Everything starts at today's real readings.
      </p>

      <div className="presets-label">Ready-made scenarios:</div>
      <div className="presets">
        {WHATIF_PRESETS.map((p) => (
          <button key={p.name} onClick={() => set(p.v)} title={p.note}>
            {p.name}
            {p.note && <small>{p.note}</small>}
          </button>
        ))}
      </div>

      <div className="wi-grid">
        <div className="wi-controls">
          <LevelSlider label="HY OAS (credit spread)" explain="How nervous lenders are. Biggest driver of PDI." now={s.oas} delta={w.dOas} min={-250} max={500} onDelta={(v) => set({ dOas: v })} />
          <LevelSlider label="2-Year Treasury" explain="Short-term rate; sets PDI's borrowing cost." now={s.y2} delta={w.d2} min={-200} max={150} onDelta={(v) => set({ d2: v })} />
          <LevelSlider label="10-Year Treasury" explain="Long-term rate; moves bond values." now={s.y10} delta={w.d10} min={-200} max={150} onDelta={(v) => set({ d10: v })} />
          <LevelSlider
            label="HY effective yield"
            explain="Total junk-bond yield = Treasuries + OAS."
            now={s.hyYield}
            delta={w.linked ? r.dHy : w.dHy}
            min={-400}
            max={600}
            disabled={w.linked}
            onDelta={(v) => set({ dHy: v })}
            hint={w.linked ? 'Linked: moves with OAS + the average of the 2Y and 10Y moves.' : 'Unlinked: whatever part of this move is not OAS is treated as a Treasury move.'}
          />
          <label className="check">
            <input type="checkbox" checked={w.linked} onChange={(e) => set({ linked: e.target.checked, dHy: r.dHy })} />
            Link HY yield to OAS + Treasuries
          </label>
        </div>

        <div className="wi-result">
          <div className={`wi-price ${tone}`}>
            <div className="wi-price-label">Estimated PDI share price in this scenario</div>
            <div className="wi-price-val">${r.newPrice.toFixed(2)}</div>
            <div className="wi-price-chg">
              {money(r.dPrice)} ({pc(r.pricePct)}) vs. today's ${s.price.toFixed(2)}
            </div>
            <div className="wi-summary">{summary}</div>
          </div>

          <div className="wi-mini">
            <div><span>NAV (value of holdings)</span><b>${r.newNav.toFixed(2)}</b><em>{pc(r.navPct)} vs today's ${s.nav.toFixed(2)}</em></div>
            <div><span>Discount to NAV</span><b>{r.newPrem.toFixed(1)}%</b><em>today {d.premium.toFixed(1)}% · more negative = cheaper</em></div>
            <div><span>Yield if bought at this price</span><b>{r.newDistYield.toFixed(2)}%</b><em>today {d.distYieldPrice.toFixed(2)}%</em></div>
            <div><span>1-year total return</span><b className={r.totalReturn12m >= 0 ? 'pos' : 'neg'}>{pc(r.totalReturn12m)}</b><em>price change + 12 monthly payouts, from today</em></div>
          </div>

          <div className="wi-parts">
            <div className="wi-parts-title">Where the price change comes from <small>(green bars push the price up, red bars push it down)</small></div>
            {parts.map((p) => (
              <div className="wi-part" key={p.k}>
                <span className="wi-part-k">{p.k}</span>
                <div className="wi-bar">
                  <div className="wi-mid" />
                  <div
                    className={`wi-fill ${p.v >= 0 ? 'pos' : 'neg'}`}
                    style={p.v >= 0
                      ? { left: '50%', width: `${(Math.abs(p.v) / maxAbs) * 50}%` }
                      : { right: '50%', width: `${(Math.abs(p.v) / maxAbs) * 50}%` }}
                  />
                </div>
                <span className={`wi-part-v ${p.v >= 0 ? 'pos' : 'neg'}`}>{money(p.v)}</span>
              </div>
            ))}
          </div>

          {w.d2 !== 0 && (
            <p className={`callout ${r.fundingIncome$ >= 0 ? 'good' : 'bad'}`}>
              Borrowing cost: a 2Y move of {bp(w.d2)} changes PDI's yearly funding bill by about{' '}
              <b>{money(r.fundingIncome$)}</b> per share ({pc(r.fundingPctOfDist)} of the yearly payout).
              {w.d2 > 0 ? ' That pressures distribution coverage.' : ' That helps distribution coverage.'}
            </p>
          )}
        </div>
      </div>

      <details className="wi-assume">
        <summary>Assumptions (editable)</summary>
        <div className="wi-assume-grid">
          <label>Spread duration (yrs)<input type="number" step="0.1" value={w.spreadDur} onChange={(e) => set({ spreadDur: parseFloat(e.target.value) || 0 })} /></label>
          <label>Rate duration (yrs)<input type="number" step="0.1" value={w.rateDur} onChange={(e) => set({ rateDur: parseFloat(e.target.value) || 0 })} /></label>
          <label>Discount move per +100 bp OAS (pts)<input type="number" step="0.5" value={w.discSens} onChange={(e) => set({ discSens: parseFloat(e.target.value) || 0 })} /></label>
          <label>2Y share of the Treasury move<input type="number" step="0.1" min="0" max="1" value={w.tsyWeight2} onChange={(e) => set({ tsyWeight2: Math.max(0, Math.min(1, parseFloat(e.target.value) || 0)) })} /></label>
        </div>
        <p className="muted">
          The portfolio moves by −duration × the yield change. Leverage of {s.leverage}% multiplies that by{' '}
          {d.equityMultiplier.toFixed(2)}× at the NAV level. The discount widens {w.discSens} pts for every 100 bp of
          spread widening (set it to 0 to hold the discount fixed). These are straight-line estimates. Real prices also
          depend on convexity, defaults, leverage changes and investor sentiment, so read the output as direction and
          rough size, not a forecast.
        </p>
      </details>
    </section>
  );
}

export default function WhatIf(props) {
  return <Gloss>{WhatIfInner(props)}</Gloss>;
}

function LevelSlider(props) {
  return <Gloss>{LevelSliderInner(props)}</Gloss>;
}
