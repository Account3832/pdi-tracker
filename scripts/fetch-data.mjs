// ---------------------------------------------------------------------------
// Pulls market data and writes two files the app reads:
//   public/data.json     recent data (about 1-5 years), loaded on every visit
//   public/history.json  long history (2006 onward) for the backtest and the
//                        historical-pattern agent, loaded only when needed
// Runs in GitHub Actions on a schedule. Needs FRED_API_KEY (free) as a secret.
//
// Sources: FRED (St. Louis Fed), US Treasury, Yahoo Finance chart API,
// Federal Reserve press-release feed, SEC EDGAR filing index for PDI.
// Every source is best-effort and range-checked. A source that fails keeps the
// previously published data, marked as stale.
// ---------------------------------------------------------------------------
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/data.json');
const OUT_HIST = resolve(dirname(fileURLToPath(import.meta.url)), '../public/history.json');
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
  igOas: 'BAMLC0A0CM', // ICE BofA US Corporate (investment grade) OAS
  real10: 'DFII10', // 10-year TIPS real yield
  be10: 'T10YIE', // 10-year breakeven inflation
  unrate: 'UNRATE', // unemployment rate (monthly)
  claims: 'ICSA', // initial jobless claims (weekly)
  cpi: 'CPIAUCSL', // CPI, all items (monthly)
  sahm: 'SAHMREALTIME', // Sahm-rule recession indicator, real-time (monthly)
};

// Long history for the backtest / pattern agent (2006 onward). Daily series are
// thinned to weekly (Friday) to keep the file small.
const HIST_FRED = {
  baa: 'BAA10Y', // Moody's Baa corporate yield minus 10Y Treasury (long-history credit spread)
  vix: 'VIXCLS', y2: 'DGS2', y10: 'DGS10', ff: 'DFF',
  stlfsi: 'STLFSI4', nfci: 'NFCI', sloos: 'DRTSCILM', delinq: 'DRBLACBS', sahm: 'SAHMREALTIME', mort30: 'MORTGAGE30US',
};
const HIST_START = '2006-01-01';

// Plausible ranges: anything outside is treated as a data error and dropped
const RANGES = {
  oas: [1, 25], hyYield: [2, 30], y2: [-1, 20], y10: [-1, 20], ff: [-1, 20], vix: [5, 100], spx: [500, 50000],
  ccc: [2, 50], bb: [0.5, 20], stlfsi: [-5, 15], nfci: [-2, 5], sloos: [-60, 100], delinq: [0, 15],
  homePx: [50, 1000], mort30: [1, 20], mortDq: [0, 20], creDq: [0, 20], cardDq: [0, 20], consDq: [0, 20],
  emOas: [0.5, 20], usd: [50, 200], sofr: [-1, 20], igOas: [0.3, 8], real10: [-3, 8], be10: [-1, 6],
  unrate: [2, 20], claims: [100000, 7000000], cpi: [100, 1000], sahm: [-2, 10], baa: [0.5, 10],
  price: [3, 60], nav: [3, 60], hyg: [30, 150], bkln: [10, 40], vix3m: [8, 90], move: [30, 300],
};
function validate(key, rows, log) {
  if (!Array.isArray(rows)) return rows;
  const r = RANGES[key];
  const seen = new Set(), out = [];
  let bad = 0;
  for (const row of rows) {
    if (!row || seen.has(row[0]) || !Number.isFinite(row[1])) { bad++; continue; }
    if (r && (row[1] < r[0] || row[1] > r[1])) { bad++; continue; }
    seen.add(row[0]); out.push(row);
  }
  out.sort((a, b) => a[0].localeCompare(b[0]));
  if (bad) log.push(`${key}: dropped ${bad} invalid/duplicate rows`);
  return out;
}
const weeklyThin = (rows) => {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const wk = Math.floor(new Date(rows[i][0] + 'T00:00:00Z').getTime() / (7 * 864e5));
    const nx = rows[i + 1] ? Math.floor(new Date(rows[i + 1][0] + 'T00:00:00Z').getTime() / (7 * 864e5)) : -1;
    if (wk !== nx) out.push(rows[i]); // last observation of each week
  }
  return out;
};

const isoDay = (d) => d.toISOString().slice(0, 10);
const start = isoDay(new Date(Date.now() - LOOKBACK_DAYS * 864e5));

async function get(url, asJson = false) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return asJson ? res.json() : res.text();
}

async function fred(id, fromOverride) {
  const LONG = ['BAMLH0A0HYM2', 'VIXCLS', 'SOFR', 'DGS2', 'BAMLH0A3HYC', 'BAMLH0A1HYBB'];
  const from = fromOverride ? fromOverride : LONG.includes(id) ? isoDay(new Date(Date.now() - 1900 * 864e5)) : ['DRTSCILM', 'DRBLACBS', 'DRSFRMACBS', 'DRCRELEXFACBS', 'DRCCLACBS', 'DRCLACBS', 'CSUSHPINSA', 'UNRATE', 'CPIAUCSL', 'SAHMREALTIME'].includes(id) ? isoDay(new Date(Date.now() - 900 * 864e5)) : start;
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
async function previous(file = 'data.json') {
  const repo = process.env.GITHUB_REPOSITORY; // owner/name inside GitHub Actions
  const url = process.env.PAGES_URL || (repo ? `https://${repo.split('/')[0].toLowerCase()}.github.io/${repo.split('/')[1]}/${file}` : null);
  if (!url) return null;
  try { return await get(`${file === 'data.json' ? url : url}?t=${Date.now()}`, true); } catch { return null; }
}

const yahooDivs = {};
const yahooVol = {};
async function yahooPrice(symbol = 'PDI', range = '1y') {
  const q = range === 'hist' ? `period1=${Math.floor(new Date(HIST_START).getTime() / 1000)}&period2=${Math.floor(Date.now() / 1000)}` : `range=${range}`;
  const json = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?${q}&interval=1d&events=div`, true);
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

  // PDI price, distributions and volume (Yahoo); NAV from Yahoo's XPDIX NAV ticker.
  // (CEFConnect's API returns an HTML block page to cloud servers, so it is no longer used.)
  try {
    series.price = await yahooPrice('PDI', '5y');
    sources.price = { ok: true, source: 'Yahoo Finance (PDI)', last: series.price.at(-1)[0] };
    if (yahooDivs.PDI) { series.pdiDiv = yahooDivs.PDI; sources.pdiDiv = { ok: true, source: 'Yahoo Finance (PDI distributions)', last: series.pdiDiv.at(-1)[0] }; }
    if (yahooVol.PDI) { series.pdiVol = yahooVol.PDI; sources.pdiVol = { ok: true, source: 'Yahoo Finance (PDI volume)', last: series.pdiVol.at(-1)[0] }; }
  } catch (e) { sources.price = { ok: false, source: 'Yahoo Finance (PDI)', error: String(e.message || e) }; }
  try {
    series.nav = await yahooPrice('XPDIX', '5y');
    sources.nav = { ok: true, source: 'Yahoo Finance (XPDIX, PDI NAV)', last: series.nav.at(-1)[0] };
  } catch (e) { sources.nav = { ok: false, source: 'Yahoo Finance (XPDIX)', error: String(e.message || e) }; }
  for (const [k, sym, name] of [['move', '%5EMOVE', 'Yahoo ^MOVE (Treasury volatility)'], ['mbb', 'MBB', 'Yahoo MBB (agency mortgage ETF)'], ['banks', '%5EBKX', 'Yahoo ^BKX (KBW bank index)']]) {
    try { series[k] = await yahooPrice(sym, '1y'); sources[k] = { ok: true, source: name, last: series[k].at(-1)[0] }; }
    catch (e) { sources[k] = { ok: false, source: name, error: String(e.message || e) }; }
  }

  // News from primary sources only: Fed press releases and PDI's SEC filings
  const news = [];
  try {
    const xml = await get('https://www.federalreserve.gov/feeds/press_all.xml');
    for (const it of xml.split('<item>').slice(1, 30)) {
      const tag = (t) => (it.match(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${t}>`)) || [])[1]?.trim();
      const title = tag('title'), link = tag('link'), date = tag('pubDate'), cat = tag('category') || '';
      if (!title) continue;
      news.push({ source: 'Federal Reserve', kind: 'fact', category: cat, title, link, date: date ? isoDay(new Date(date)) : '' });
    }
    sources.fedNews = { ok: true, source: 'Federal Reserve press releases (RSS)', last: news[0]?.date || '' };
  } catch (e) { sources.fedNews = { ok: false, source: 'Federal Reserve press releases (RSS)', error: String(e.message || e) }; }
  // SEC requires a contact email in the User-Agent. Set a SEC_CONTACT secret (your email) to enable this.
  if (!process.env.SEC_CONTACT) sources.secFilings = { ok: false, source: 'SEC EDGAR (PDI filings)', error: 'skipped: add a SEC_CONTACT secret (your email) to enable' };
  else try {
    const j = await fetch('https://data.sec.gov/submissions/CIK0001510599.json', { headers: { 'User-Agent': `pdi-tracker ${process.env.SEC_CONTACT}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
    const f = j.filings?.recent || {};
    for (let i = 0; i < Math.min(25, f.form?.length || 0); i++) {
      news.push({ source: 'SEC EDGAR', kind: 'fact', category: f.form[i], title: `PDI filed ${f.form[i]}${f.primaryDocDescription?.[i] ? ` (${f.primaryDocDescription[i]})` : ''}`, link: `https://www.sec.gov/Archives/edgar/data/1510599/${f.accessionNumber[i].replace(/-/g, '')}/${f.primaryDocument[i]}`, date: f.filingDate[i] });
    }
    sources.secFilings = { ok: true, source: 'SEC EDGAR (PDI filings)', last: f.filingDate?.[0] || '' };
  } catch (e) { sources.secFilings = { ok: false, source: 'SEC EDGAR (PDI filings)', error: String(e.message || e) }; }

  // Carry forward yesterday's data for anything still missing
  const prev = await previous();
  for (const k of Object.keys(sources)) {
    if (sources[k].ok || !prev?.series?.[k]?.length) continue;
    series[k] = prev.series[k];
    // Never silently: the figure is flagged as carried over, with when it was last retrieved successfully
    sources[k] = { ok: true, stale: true, carried: true, source: `${sources[k].source} (failed today — showing the last successful download)`, last: series[k].at(-1)[0], error: sources[k].error, retrievedAt: prev.sources?.[k]?.retrievedAt || prev.generatedAt };
  }

  const okCount = Object.values(sources).filter((s) => s.ok).length;
  if (okCount === 0) {
    // Keep whatever data.json already exists rather than overwriting it with nothing
    console.error('All sources failed; leaving existing data.json in place.');
    console.error(JSON.stringify(sources, null, 2));
    try { await readFile(OUT); } catch { process.exitCode = 1; }
    return;
  }

  const vlog = [];
  for (const k of Object.keys(series)) if (!k.startsWith('b_') && !['pdiDiv', 'hygVol', 'pdiVol'].includes(k)) series[k] = validate(k, series[k], vlog);
  const runAt = new Date().toISOString();
  for (const k of Object.keys(sources)) if (sources[k].ok && !sources[k].carried) sources[k].retrievedAt = runAt;

  // ---- Independent cross-checks: the same figure from a second source ----
  const checks = {};
  const lastCommon = (a, b) => {
    if (!a?.length || !b?.length) return null;
    const m = new Map(b.map((r) => [r[0], r[1]]));
    for (let i = a.length - 1; i >= Math.max(0, a.length - 15); i--) if (m.has(a[i][0])) return { d: a[i][0], a: a[i][1], b: m.get(a[i][0]) };
    return null;
  };
  const check = (key, other, otherName, tol, pctTol = false) => {
    const c = lastCommon(series[key], other);
    if (!c) { checks[key] = { status: 'unchecked', with: otherName, note: 'no overlapping date to compare' }; return; }
    const diff = pctTol ? Math.abs(c.a / c.b - 1) * 100 : Math.abs(c.a - c.b);
    checks[key] = { status: diff <= tol ? 'verified' : 'conflict', with: otherName, date: c.d, ours: c.a, theirs: c.b, diff: +diff.toFixed(4), tol, unit: pctTol ? '%' : 'pts' };
  };
  try {
    const t = await treasury();
    if (sources.y2?.source?.startsWith('FRED')) check('y2', t.y2, 'US Treasury daily yield curve', 0.03);
    if (sources.y10?.source?.startsWith('FRED')) check('y10', t.y10, 'US Treasury daily yield curve', 0.03);
  } catch (e) { checks.y2 = checks.y10 = { status: 'unchecked', with: 'US Treasury', note: String(e.message || e) }; }
  // PDI price: second source is Nasdaq's own quote history, with Stooq as a fallback
  {
    const tries = [
      ['Nasdaq (PDI close)', async () => {
        const from = isoDay(new Date(Date.now() - 40 * 864e5)), to = isoDay(new Date());
        const res = await fetch(`https://api.nasdaq.com/api/quote/PDI/historical?assetclass=stocks&fromdate=${from}&todate=${to}&limit=60`, { headers: { ...UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }, signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = await res.json();
        const rows = (j?.data?.tradesTable?.rows || []).map((r) => { const [m, d, y] = String(r.date).split('/'); return [`${y}-${m}-${d}`, parseFloat(String(r.close).replace(/[$,]/g, ''))]; }).filter((r) => Number.isFinite(r[1]));
        if (!rows.length) throw new Error('no rows');
        return rows.reverse();
      }],
      ['Stooq (PDI close)', async () => {
        const csv = await get('https://stooq.com/q/d/l/?s=pdi.us&i=d');
        const rows = csv.trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).filter((c) => c.length >= 5).map((c) => [c[0], parseFloat(c[4])]).filter((r) => Number.isFinite(r[1]));
        if (!rows.length) throw new Error('no rows');
        return rows;
      }],
    ];
    const errs = [];
    for (const [name, fn] of tries) {
      try { check('price', await fn(), name, 0.5, true); break; } catch (e) { errs.push(`${name}: ${e.message || e}`); }
    }
    if (!checks.price) checks.price = { status: 'unchecked', with: 'Nasdaq / Stooq', note: errs.join('; ') };
  }
  for (const [k, sym, name, tol, pct] of [['vix', '%5EVIX', 'Yahoo ^VIX', 0.6, false], ['spx', '%5EGSPC', 'Yahoo ^GSPC', 0.3, true]]) {
    if (!sources[k]?.source?.startsWith('FRED')) continue;
    try { check(k, await yahooPrice(sym, '1mo'), name, tol, pct); } catch (e) { checks[k] = { status: 'unchecked', with: name, note: String(e.message || e) }; }
  }
  // Internal consistency: junk yield − junk spread should look like a Treasury yield
  {
    const c = lastCommon(series.hyYield, series.oas), y = series.y2?.at(-1)?.[1], y10 = series.y10?.at(-1)?.[1];
    if (c && y != null && y10 != null) {
      const tsy = c.a - c.b, lo = Math.min(y, y10) - 1, hi = Math.max(y, y10) + 1;
      const okc = tsy >= lo && tsy <= hi;
      checks.oas = checks.hyYield = { status: okc ? 'consistent' : 'conflict', with: 'internal check: junk yield − spread vs Treasury yields', date: c.d, note: `junk yield − spread = ${tsy.toFixed(2)}%, Treasury yields ${y.toFixed(2)}–${y10.toFixed(2)}%` };
    }
  }

  // ---- Abnormal-move detection: today's change vs the last year of daily changes ----
  const anomalies = {};
  for (const k of ['price', 'nav', 'oas', 'hyYield', 'y2', 'y10', 'vix', 'ccc', 'bb', 'sofr', 'hyg']) {
    const r = series[k]; if (!r || r.length < 60) continue;
    const ch = r.slice(-251).map((x, i, a) => (i ? x[1] - a[i - 1][1] : null)).filter((x) => x != null);
    const last = ch.at(-1), hist = ch.slice(0, -1);
    const m = hist.reduce((a, b) => a + b, 0) / hist.length;
    const sd = Math.sqrt(hist.reduce((a, b) => a + (b - m) ** 2, 0) / hist.length) || 1e-9;
    const z = (last - m) / sd;
    if (Math.abs(z) > 5) anomalies[k] = { date: r.at(-1)[0], change: +last.toFixed(4), z: +z.toFixed(1), note: 'Unusually large one-day move; check against another source before relying on it.' };
  }
  Object.entries(checks).forEach(([k, c]) => console.log(`  ⇄ ${k.padEnd(8)} ${c.status} vs ${c.with}${c.diff != null ? ` (diff ${c.diff}${c.unit === '%' ? '%' : ''}, tol ${c.tol})` : c.note ? ` — ${c.note}` : ''}`));
  Object.entries(anomalies).forEach(([k, a]) => console.log(`  ⚠ ${k} abnormal move ${a.change} (z ${a.z})`));
  // Release dates the app needs to avoid look-ahead (FRED shows the period start, not when it was published)
  const data = { generatedAt: runAt, sample: false, sources, series, checks, anomalies, news: news.length ? news : prev?.news || [], validation: vlog };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(data));
  console.log(`Wrote ${OUT}`);
  vlog.forEach((l) => console.log('  ! ' + l));

  // ---- Long history (2006 onward) ----
  const hist = { generatedAt: data.generatedAt, start: HIST_START, series: {}, sources: {} };
  await Promise.all(Object.entries(HIST_FRED).map(async ([k, id]) => {
    try {
      let rows = validate(k, await fred(id, HIST_START), vlog);
      if (rows.length > 2000) rows = weeklyThin(rows);
      hist.series[k] = rows; hist.sources[k] = { ok: true, source: `FRED ${id}`, first: rows[0][0], last: rows.at(-1)[0] };
    } catch (e) { hist.sources[k] = { ok: false, source: `FRED ${id}`, error: String(e.message || e) }; }
  }));
  for (const [k, sym] of [['hyg', 'HYG'], ['jnk', 'JNK'], ['pdi', 'PDI'], ['pdiNav', 'XPDIX'], ['spx', '%5EGSPC']]) {
    try {
      const rows = weeklyThin(await yahooPrice(sym, 'hist'));
      hist.series[k] = rows; hist.sources[k] = { ok: true, source: `Yahoo ${decodeURIComponent(sym)}`, first: rows[0][0], last: rows.at(-1)[0] };
      if (k === 'pdi' && yahooDivs.PDI) hist.series.pdiDiv = yahooDivs.PDI;
      if (k === 'hyg' && yahooDivs.HYG) hist.series.hygDiv = yahooDivs.HYG;
    } catch (e) { hist.sources[k] = { ok: false, source: `Yahoo ${sym}`, error: String(e.message || e) }; }
    await sleep(300);
  }
  const prevHist = await previous('history.json');
  for (const k of Object.keys(hist.sources)) if (!hist.sources[k].ok && prevHist?.series?.[k]) { hist.series[k] = prevHist.series[k]; hist.sources[k] = { ...hist.sources[k], ok: true, stale: true }; }
  await writeFile(OUT_HIST, JSON.stringify(hist));
  for (const [k, s] of Object.entries(hist.sources)) console.log(`  H ${s.ok ? '✓' : '✗'} ${k.padEnd(8)} ${s.source} ${s.ok ? `${s.first} → ${s.last} (${hist.series[k].length})` : s.error}`);
  for (const [k, v] of Object.entries(series)) if (Array.isArray(v) && v.length) console.log(`  · ${k.padEnd(10)} ${v.length} rows ${v[0][0]} → ${v.at(-1)[0]}`);
  for (const [k, s] of Object.entries(sources)) console.log(`  ${s.ok ? (s.stale ? '~' : '✓') : '✗'} ${k.padEnd(8)} ${s.source}${s.ok ? ` (last ${s.last})` : ` — ${s.error}`}`);
}

main();
