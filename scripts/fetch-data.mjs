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
const LOOKBACK_DAYS = 400;
const UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Accept: 'text/csv,application/json,text/plain,*/*',
  'Accept-Language': 'en-US,en;q=0.9',
};
const FRED_KEY = process.env.FRED_API_KEY || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FRED = {
  oas: 'BAMLH0A0HYM2',
  hyYield: 'BAMLH0A0HYM2EY',
  y2: 'DGS2',
  y10: 'DGS10',
  ff: 'DFF',
  vix: 'VIXCLS',
  spx: 'SP500',
  ccc: 'BAMLH0A3HYC', // ICE BofA CCC & lower OAS
  bb: 'BAMLH0A1HYBB', // ICE BofA BB OAS
  stlfsi: 'STLFSI4', // St. Louis Fed Financial Stress Index (weekly)
  nfci: 'NFCI', // Chicago Fed National Financial Conditions Index (weekly)
  sloos: 'DRTSCILM', // Senior Loan Officer Survey: net % of banks tightening C&I loans (quarterly)
  delinq: 'DRBLACBS', // Delinquency rate on business loans (quarterly)
  // Beyond junk bonds: the rest of PDI's portfolio
  homePx: 'CSUSHPINSA', // S&P CoreLogic Case-Shiller U.S. National Home Price Index (monthly)
  mort30: 'MORTGAGE30US', // 30-year fixed mortgage rate (weekly)
  mortDq: 'DRSFRMACBS', // Delinquency rate, single-family residential mortgages (quarterly)
  creDq: 'DRCRELEXFACBS', // Delinquency rate, commercial real estate loans ex farmland (quarterly)
  cardDq: 'DRCCLACBS', // Delinquency rate, credit card loans (quarterly)
  consDq: 'DRCLACBS', // Delinquency rate, consumer loans (quarterly)
  emOas: 'BAMLEMCBPIOAS', // ICE BofA Emerging Markets Corporate Plus OAS
  usd: 'DTWEXBGS', // Nominal broad U.S. dollar index
  sofr: 'SOFR', // Secured Overnight Financing Rate
};

const isoDay = (d) => d.toISOString().slice(0, 10);
const start = isoDay(new Date(Date.now() - LOOKBACK_DAYS * 864e5));

async function get(url, asJson = false) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return asJson ? res.json() : res.text();
}

async function fred(id) {
  const LONG = ['BAMLH0A0HYM2', 'VIXCLS', 'SOFR', 'DGS2', 'BAMLH0A3HYC', 'BAMLH0A1HYBB'];
  const from = LONG.includes(id) ? isoDay(new Date(Date.now() - 1900 * 864e5)) : ['DRTSCILM', 'DRBLACBS', 'DRSFRMACBS', 'DRCRELEXFACBS', 'DRCCLACBS', 'DRCLACBS', 'CSUSHPINSA'].includes(id) ? isoDay(new Date(Date.now() - 900 * 864e5)) : start;
  if (FRED_KEY) {
    // Official API (free key) — most reliable from cloud servers
    const j = await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${FRED_KEY}&file_type=json&observation_start=${from}`, true);
    const out = (j.observations || []).map((o) => [o.date, parseFloat(o.value)]).filter((r) => Number.isFinite(r[1]));
    if (!out.length) throw new Error('no observations');
    return out;
  }
  let csv;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { csv = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${from}`); break; }
    catch (e) { if (attempt === 2) throw e; await sleep(1500 * (attempt + 1)); }
  }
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

// Treasury par yields straight from the US Treasury (backup for 2Y / 10Y)
async function treasury() {
  const years = [...new Set([new Date(start).getUTCFullYear(), new Date().getUTCFullYear()])];
  const y2 = [], y10 = [], ff = [];
  for (const yr of years) {
    const csv = await get(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${yr}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${yr}&page&_format=csv`);
    const [head, ...rows] = csv.trim().split(/\r?\n/);
    const cols = head.split(',').map((c) => c.replace(/"/g, '').trim());
    const i2 = cols.indexOf('2 Yr'), i10 = cols.indexOf('10 Yr'), i1m = cols.indexOf('1 Mo');
    if (i2 < 0 || i10 < 0) throw new Error('unexpected Treasury CSV columns');
    for (const r of rows) {
      const c = r.split(',').map((x) => x.replace(/"/g, '').trim());
      const [mm, dd, yyyy] = c[0].split('/');
      const day = `${yyyy}-${mm}-${dd}`;
      if (day < start) continue;
      const a = parseFloat(c[i2]), b = parseFloat(c[i10]);
      if (Number.isFinite(a)) y2.push([day, a]);
      if (Number.isFinite(b)) y10.push([day, b]);
      const m1 = i1m >= 0 ? parseFloat(c[i1m]) : NaN;
      if (Number.isFinite(m1)) ff.push([day, m1]);
    }
  }
  y2.sort((a, b) => a[0].localeCompare(b[0]));
  y10.sort((a, b) => a[0].localeCompare(b[0]));
  ff.sort((a, b) => a[0].localeCompare(b[0]));
  if (!y2.length) throw new Error('no rows');
  return { y2, y10, ff };
}

// The previously deployed data.json, used to carry forward any series that fails today
async function previous() {
  const repo = process.env.GITHUB_REPOSITORY; // owner/name inside GitHub Actions
  const url = process.env.PAGES_URL || (repo ? `https://${repo.split('/')[0].toLowerCase()}.github.io/${repo.split('/')[1]}/data.json` : null);
  if (!url) return null;
  try { return await get(`${url}?t=${Date.now()}`, true); } catch { return null; }
}

const yahooDivs = {};
const yahooVol = {};
async function yahooPrice(symbol = 'PDI', range = '1y') {
  const json = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=${range}&interval=1d&events=div`, true);
  const divs = json?.chart?.result?.[0]?.events?.dividends;
  const vols = json?.chart?.result?.[0]?.indicators?.quote?.[0]?.volume;
  const tss = json?.chart?.result?.[0]?.timestamp;
  if (vols && tss) yahooVol[symbol] = tss.map((t, i) => [isoDay(new Date(t * 1000)), vols[i]]).filter((r) => Number.isFinite(r[1]));
  if (divs) yahooDivs[symbol] = Object.values(divs).map((d) => [isoDay(new Date(d.date * 1000)), d.amount]).sort((a, b) => a[0].localeCompare(b[0]));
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

  // Backups for anything FRED refused
  if (!series.y2 || !series.y10 || !series.ff) {
    try {
      const t = await treasury();
      for (const k of ['y2', 'y10', 'ff']) if (!series[k] && t[k].length) { series[k] = t[k]; sources[k] = { ok: true, source: k === 'ff' ? 'US Treasury 1-month bill (fed funds proxy)' : 'US Treasury', last: t[k].at(-1)[0] }; }
    } catch (e) { /* keep FRED error */ }
  }
  for (const [k, sym, name, rng] of [['hyg', 'HYG', 'Yahoo HYG (HY bond ETF)', '5y'], ['vix3m', '%5EVIX3M', 'Yahoo ^VIX3M'], ['bkln', 'BKLN', 'Yahoo BKLN (leveraged loan ETF)']]) {
    try { series[k] = await yahooPrice(sym, rng || '1y'); sources[k] = { ok: true, source: name, last: series[k].at(-1)[0] }; }
    catch (e) { sources[k] = { ok: false, source: name, error: String(e.message || e) }; }
  }
  if (yahooVol.HYG) { series.hygVol = yahooVol.HYG; sources.hygVol = { ok: true, source: 'Yahoo HYG volume', last: series.hygVol.at(-1)[0] }; }
  // Breadth: how many credit funds are above their moving averages (stand-in for bond-level breadth)
  const BREADTH = ['JNK', 'USHY', 'SHYG', 'ANGL', 'SRLN', 'EMB', 'LQD', 'PDO', 'PTY', 'PCN', 'PFL', 'PFN', 'PHK', 'PAXS'];
  let bOk = 0;
  for (const tk of BREADTH) {
    try { series['b_' + tk] = await yahooPrice(tk, '1y'); bOk++; } catch { /* skip */ }
    await sleep(250);
  }
  sources.breadth = bOk ? { ok: true, source: `Yahoo: ${bOk} of ${BREADTH.length} credit funds (plus HYG, BKLN, PDI)`, last: series.b_JNK?.at(-1)?.[0] || '' } : { ok: false, source: 'Yahoo credit funds', error: 'none loaded' };
  for (const [k, sym, name] of [['vix', '%5EVIX', 'Yahoo ^VIX'], ['spx', '%5EGSPC', 'Yahoo ^GSPC']]) {
    if (series[k]) continue;
    try { series[k] = await yahooPrice(sym); sources[k] = { ok: true, source: name, last: series[k].at(-1)[0] }; } catch { /* keep FRED error */ }
  }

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
      series.nav = await yahooPrice('XPDIX', '5y');
      sources.nav = { ok: true, source: 'Yahoo Finance (XPDIX)', last: series.nav.at(-1)[0] };
    } catch (e3) {
      sources.nav = { ok: false, source: 'CEFConnect / Yahoo XPDIX', error: String(e3.message || e3) };
    }
    try {
      series.price = await yahooPrice('PDI', '5y');
      if (yahooDivs.PDI) { series.pdiDiv = yahooDivs.PDI; sources.pdiDiv = { ok: true, source: 'Yahoo Finance (PDI distributions)', last: series.pdiDiv.at(-1)[0] }; }
      sources.price = { ok: true, source: 'Yahoo Finance', last: series.price.at(-1)[0] };
    } catch (e2) {
      sources.price = { ok: false, source: 'CEFConnect / Yahoo Finance', error: String(e2.message || e2) };
    }
  }

  // Carry forward yesterday's data for anything still missing
  const prev = await previous();
  for (const k of Object.keys(sources)) {
    if (sources[k].ok || !prev?.series?.[k]?.length) continue;
    series[k] = prev.series[k];
    sources[k] = { ok: true, stale: true, source: `${sources[k].source} (failed today — kept previous data)`, last: series[k].at(-1)[0], error: sources[k].error };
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
  for (const [k, v] of Object.entries(series)) if (Array.isArray(v) && v.length) console.log(`  · ${k.padEnd(10)} ${v.length} rows ${v[0][0]} → ${v.at(-1)[0]}`);
  for (const [k, s] of Object.entries(sources)) console.log(`  ${s.ok ? (s.stale ? '~' : '✓') : '✗'} ${k.padEnd(8)} ${s.source}${s.ok ? ` (last ${s.last})` : ` — ${s.error}`}`);
}

main();
