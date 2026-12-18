// ---------------------------------------------------------------------------
// Pulls the latest market data and writes public/data.json.
// Runs in GitHub Actions on a schedule (no API keys needed), or locally with:
//   npm run fetch-data
//
// Sources
//   FRED (St. Louis Fed) CSV downloads — no key required:
//     BAMLH0A0HYM2    ICE BofA US High Yield Index OAS (%)
//     BAMLH0A0HYM2EY  ICE BofA US High Yield Index Effective Yield (%)
//     DGS2 / DGS10    2Y / 10Y Treasury constant-maturity yields (%)
//     DFF             Effective fed funds rate (%), used to read Fed expectations
//     VIXCLS          CBOE VIX close
//     SP500           S&P 500 index level
//   CEFConnect pricing history for PDI market price + NAV (primary)
//   Yahoo Finance chart API for PDI market price (fallback, price only)
//
// Every source is best-effort: a failed source is reported in data.json and the
// app keeps your manual value for that input.
// ---------------------------------------------------------------------------
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/data.json');
const LOOKBACK_DAYS = 200;
const UA = { 'User-Agent': 'Mozilla/5.0 (pdi-tracker; +https://github.com)', Accept: '*/*' };

const FRED = {
  oas: 'BAMLH0A0HYM2',
  hyYield: 'BAMLH0A0HYM2EY',
  y2: 'DGS2',
  y10: 'DGS10',
  ff: 'DFF',
  vix: 'VIXCLS',
  spx: 'SP500',
};

const isoDay = (d) => d.toISOString().slice(0, 10);
const start = isoDay(new Date(Date.now() - LOOKBACK_DAYS * 864e5));

async function get(url, asJson = false) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return asJson ? res.json() : res.text();
}

async function fred(id) {
  const csv = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`);
  const rows = csv.trim().split(/\r?\n/).slice(1);
  const out = [];
  for (const r of rows) {
    const [date, v] = r.split(',');
    const n = parseFloat(v);
    if (date && Number.isFinite(n)) out.push([date, n]);
  }
  if (!out.length) throw new Error('no observations');
  return out;
}

// Find the first array of objects anywhere in a JSON blob whose items have a NAV-like field
function findPriceHistory(obj) {
  if (Array.isArray(obj) && obj.length && typeof obj[0] === 'object' && Object.keys(obj[0]).some((k) => /nav/i.test(k))) return obj;
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj)) {
      const hit = findPriceHistory(v);
      if (hit) return hit;
    }
  }
  return null;
}

async function cefconnect() {
  const json = await get('https://www.cefconnect.com/api/v3/pricinghistory/PDI/6M', true);
  const rows = findPriceHistory(json);
  if (!rows) throw new Error('unexpected response shape');
  const price = [];
  const nav = [];
  for (const r of rows) {
    const dateRaw = r.DataDate || r.Date || r.DataDateDisplay;
    const d = new Date(dateRaw);
    if (Number.isNaN(d.getTime())) continue;
    const day = isoDay(d);
    const p = parseFloat(r.Data ?? r.Price ?? r.MarketPrice);
    const n = parseFloat(r.NAVData ?? r.NAV ?? r.Nav);
    if (Number.isFinite(p)) price.push([day, p]);
    if (Number.isFinite(n)) nav.push([day, n]);
  }
  if (!price.length || !nav.length) throw new Error('no price/NAV rows');
  price.sort((a, b) => a[0].localeCompare(b[0]));
  nav.sort((a, b) => a[0].localeCompare(b[0]));
  return { price, nav };
}

async function yahooPrice(symbol = 'PDI') {
  const json = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=6mo&interval=1d`, true);
  const r = json?.chart?.result?.[0];
  const ts = r?.timestamp || [];
  const close = r?.indicators?.quote?.[0]?.close || [];
  const out = [];
  ts.forEach((t, i) => {
    if (Number.isFinite(close[i])) out.push([isoDay(new Date(t * 1000)), Math.round(close[i] * 100) / 100]);
  });
  if (!out.length) throw new Error('no prices');
  return out;
}

async function main() {
  const series = {};
  const sources = {};

  await Promise.all(
    Object.entries(FRED).map(async ([key, id]) => {
      try {
        series[key] = await fred(id);
        sources[key] = { ok: true, source: `FRED ${id}`, last: series[key].at(-1)[0] };
      } catch (e) {
        sources[key] = { ok: false, source: `FRED ${id}`, error: String(e.message || e) };
      }
    })
  );

  try {
    const { price, nav } = await cefconnect();
    series.price = price;
    series.nav = nav;
    sources.price = { ok: true, source: 'CEFConnect', last: price.at(-1)[0] };
    sources.nav = { ok: true, source: 'CEFConnect', last: nav.at(-1)[0] };
  } catch (e) {
    sources.nav = { ok: false, source: 'CEFConnect', error: String(e.message || e) };
    // NAV fallback: Yahoo publishes closed-end fund NAVs under X<ticker>X
    try {
      series.nav = await yahooPrice('XPDIX');
      sources.nav = { ok: true, source: 'Yahoo Finance (XPDIX)', last: series.nav.at(-1)[0] };
    } catch (e3) {
      sources.nav = { ok: false, source: 'CEFConnect / Yahoo XPDIX', error: String(e3.message || e3) };
    }
    try {
      series.price = await yahooPrice();
      sources.price = { ok: true, source: 'Yahoo Finance', last: series.price.at(-1)[0] };
    } catch (e2) {
      sources.price = { ok: false, source: 'CEFConnect / Yahoo Finance', error: String(e2.message || e2) };
    }
  }

  const okCount = Object.values(sources).filter((s) => s.ok).length;
  if (okCount === 0) {
    // Keep whatever data.json already exists rather than overwriting it with nothing
    console.error('All sources failed; leaving existing data.json in place.');
    console.error(JSON.stringify(sources, null, 2));
    try { await readFile(OUT); } catch { process.exitCode = 1; }
    return;
  }

  const data = { generatedAt: new Date().toISOString(), sample: false, sources, series };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(data));
  console.log(`Wrote ${OUT}`);
  for (const [k, s] of Object.entries(sources)) console.log(`  ${s.ok ? '✓' : '✗'} ${k.padEnd(8)} ${s.source}${s.ok ? ` (last ${s.last})` : ` — ${s.error}`}`);
}

main();
