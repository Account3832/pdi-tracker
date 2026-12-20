// Small math and technical-analysis helpers shared by the agents.
export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
export function std(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
export const bp = (x) => (x == null ? 'n/a' : `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))} bp`);
export const pc = (x, d = 1) => (x == null ? 'n/a' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}%`);
export const ord = (p) => {
  const n = Math.round(p * 100);
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${s} percentile`;
};

export const longDate = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

export function ema(vals, n) {
  const k = 2 / (n + 1), out = [];
  vals.forEach((v, i) => out.push(i ? v * k + out[i - 1] * (1 - k) : v));
  return out;
}

// Wilder RSI; returns the full series (null until enough data)
export function rsi(vals, n = 14) {
  const out = new Array(vals.length).fill(null);
  if (vals.length <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = vals[i] - vals[i - 1]; g += Math.max(d, 0); l += Math.max(-d, 0); }
  g /= n; l /= n;
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

export function macd(vals) {
  const a = ema(vals, 12), b = ema(vals, 26);
  const line = a.map((x, i) => x - b[i]);
  const signal = ema(line, 9);
  return { line, signal, hist: line.map((x, i) => x - signal[i]) };
}

export const sma = (vals, n) => (vals.length >= n ? mean(vals.slice(-n)) : null);

export function bollinger(vals, n = 20, k = 2) {
  if (vals.length < n) return null;
  const w = vals.slice(-n), m = mean(w), s = std(w);
  return { mid: m, upper: m + k * s, lower: m - k * s, pctB: s ? (vals.at(-1) - (m - k * s)) / (2 * k * s) : 0.5 };
}

// Lognormal fit to published long-run ICE BofA US HY OAS facts (1997-2025 mean
// 5.23%; 3.27% ≈ 18th percentile). Approximation, labelled as such in the UI.
export function longRunOasPct(oas) {
  if (!(oas > 0)) return null;
  return normCdf((Math.log(oas) - Math.log(4.8)) / 0.42);
}
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}
