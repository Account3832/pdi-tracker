import React, { useEffect, useMemo, useRef, useState } from 'react';

// Measure an element's width so SVGs draw at real pixel size
export function useWidth() {
  // Callback ref, so the observer follows the element even when it is replaced
  // (e.g. a placeholder swapped for the chart once data arrives)
  const [node, setNode] = useState(null);
  const [w, setW] = useState(300);
  useEffect(() => {
    if (!node) return undefined;
    setW(Math.max(120, Math.round(node.getBoundingClientRect().width)));
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width))));
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return [setNode, w];
}

const toT = (d) => new Date(d + 'T00:00:00Z').getTime();
const fmtDate = (t, long) =>
  new Date(t).toLocaleDateString('en-US', long ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });

function niceTicks(min, max, n = 4) {
  const span = max - min || 1;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || mag * 10;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

// ---------------------------------------------------------------------------
// Multi-series line chart with crosshair tooltip and direct end labels
// series: [{ name, color, data: [[isoDate, value], ...] }]
// ---------------------------------------------------------------------------
export function LineChart({ series, height = 280, format = (v) => v.toFixed(2), ariaLabel }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const pad = { t: 16, r: 72, b: 28, l: 8 };

  const { xs, ys, ticks, tMin, tMax, pts } = useMemo(() => {
    const all = series.flatMap((s) => s.data);
    if (!all.length) return { pts: [] };
    const ts = all.map((d) => toT(d[0]));
    const vs = all.map((d) => d[1]);
    const tMin = Math.min(...ts), tMax = Math.max(...ts);
    const vMin = Math.min(...vs), vMax = Math.max(...vs);
    const padV = (vMax - vMin) * 0.08 || 0.5;
    const ticks = niceTicks(vMin - padV, vMax + padV, 4);
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const xs = (t) => pad.l + ((t - tMin) / (tMax - tMin || 1)) * (width - pad.l - pad.r);
    const ys = (v) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - pad.t - pad.b);
    const pts = series.map((s) => s.data.map(([d, v]) => ({ t: toT(d), v, x: xs(toT(d)), y: ys(v) })));
    return { xs, ys, ticks, tMin, tMax, pts };
  }, [series, width, height]);

  if (!pts.length) return <div ref={ref} className="chart-empty">No data yet</div>;

  // Month ticks along the x axis
  const xTicks = [];
  const d0 = new Date(tMin);
  const long = tMax - tMin > 420 * 864e5;
  for (let d = new Date(Date.UTC(d0.getUTCFullYear(), long ? 12 : d0.getUTCMonth() + 1, 1)); d.getTime() <= tMax; d.setUTCMonth(d.getUTCMonth() + (long ? 12 : 1))) {
    xTicks.push(d.getTime());
  }

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const base = pts[0];
    let best = 0;
    for (let i = 1; i < base.length; i++) if (Math.abs(base[i].x - x) < Math.abs(base[best].x - x)) best = i;
    setHover(base[best].t);
  };

  const at = (arr, t) => arr.reduce((b, p) => (Math.abs(p.t - t) < Math.abs(b.t - t) ? p : b), arr[0]);
  const hx = hover != null ? xs(hover) : null;
  const ends = pts.map((p) => p[p.length - 1]);
  // Direct end labels: the upper line is labeled above its end, the lower one below
  const order = ends.map((p, i) => [p.y, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const labelY = ends.map((p, i) => (order.indexOf(i) === 0 ? p.y - 10 : p.y + 20));

  return (
    <div ref={ref} className="chart" role="img" aria-label={ariaLabel}>
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={ys(v)} y2={ys(v)} className="grid" />
            <text x={width - pad.r + 8} y={ys(v) + 4} className="axis">{format(v)}</text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={xs(t)} y={height - 8} className="axis" textAnchor="middle">
            {long ? new Date(t).getUTCFullYear() : new Date(t).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}
          </text>
        ))}
        {pts.map((p, i) => (
          <path
            key={series[i].name}
            d={p.map((q, j) => `${j ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('')}
            fill="none"
            stroke={series[i].color}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {hover == null && ends.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r="4" fill={series[i].color} stroke="#fff" strokeWidth="2" />
          </g>
        ))}
        {hover == null && series.length > 1 && ends.map((p, i) => (
          <text key={i} x={p.x - 2} y={labelY[i]} className="end-label" textAnchor="end">{series[i].name}</text>
        ))}
        {hx != null && (
          <g>
            <line x1={hx} x2={hx} y1={pad.t} y2={height - pad.b} className="crosshair" />
            {pts.map((p, i) => {
              const q = at(p, hover);
              return <circle key={i} cx={q.x} cy={q.y} r="4.5" fill={series[i].color} stroke="#fff" strokeWidth="2" />;
            })}
          </g>
        )}
      </svg>
      {hx != null && (
        <div className="tooltip" style={{ left: Math.min(Math.max(hx, 80), width - 150) }}>
          <div className="tt-date">{fmtDate(hover, true)}</div>
          {pts.map((p, i) => (
            <div key={i} className="tt-row">
              <span className="tt-key" style={{ background: series[i].color }} />
              <span>{series[i].name}</span>
              <b>{format(at(p, hover).v)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sparkline for metric cards (one series, no axes) with hover readout
// ---------------------------------------------------------------------------
export function Sparkline({ data, color, height = 44, format = (v) => v.toFixed(2) }) {
  const [ref, width] = useWidth();
  const [hi, setHi] = useState(null);
  if (!data || data.length < 2) return <div ref={ref} style={{ height }} />;
  const vs = data.map((d) => d[1]);
  const min = Math.min(...vs), max = Math.max(...vs);
  const x = (i) => 2 + (i / (data.length - 1)) * (width - 4);
  const y = (v) => 4 + (1 - (v - min) / (max - min || 1)) * (height - 8);
  const d = data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const last = data.length - 1;
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left - 2) / (width - 4)) * (data.length - 1));
    setHi(Math.max(0, Math.min(last, i)));
  };
  return (
    <div ref={ref} className="spark">
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHi(null)}>
        <defs>
          <linearGradient id={`g${color.slice(1)}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.16" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${d}L${x(last)},${height}L${x(0)},${height}Z`} fill={`url(#g${color.slice(1)})`} />
        <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        <circle cx={x(hi ?? last)} cy={y(data[hi ?? last][1])} r="3.5" fill={color} stroke="#fff" strokeWidth="2" />
      </svg>
      {hi != null && (
        <div className="spark-tip">{fmtDate(toT(data[hi][0]))}: <b>{format(data[hi][1])}</b></div>
      )}
    </div>
  );
}
