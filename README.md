# PDI Tracker

A credit-market and PIMCO Dynamic Income Fund (PDI) regime tracker. Enter (or paste) current readings for PDI price/NAV, ICE BofA HY OAS and effective yield, 2Y/10Y Treasuries, Fed expectations, VIX and multi-week trend directions, and the app:

- calculates premium/discount to NAV, a discount z-score, distribution yields, the 2s10s curve and levered carry
- classifies the backdrop as **Bearish / Stress Widening**, **Mixed / Choppy Bottoming** or **Constructive Turnaround Watch**, with a pass/watch/fail checklist
- explains the live mechanics: 2Y vs. funding cost (healthy pullback vs. panic drop), OAS vs. effective yield vs. equities, and discount + payout cushion (coverage, ROC, tax-loss season)
- runs a what-if sandbox for spread, rate and discount moves through PDI's leverage
- saves dated snapshots in your browser (localStorage) with JSON export/import, and derives multi-week moves from them

> Educational tracking framework only. Not financial advice and not a bottom-timing signal.

## Automatic data updates

The GitHub Action runs on every push and twice each weekday (about 11:17 am and 6:17 pm ET). Each run executes `scripts/fetch-data.mjs`, which writes `public/data.json`, and then redeploys the site. When the page loads it reads that file, fills in the inputs and works out the trends on its own. It also checks again every 30 minutes while it is open.

| Input | Source |
|---|---|
| HY OAS, HY effective yield | FRED `BAMLH0A0HYM2`, `BAMLH0A0HYM2EY` (ICE BofA) |
| 2Y, 10Y Treasury | FRED `DGS2`, `DGS10` |
| Fed expectations | 2Y vs. effective fed funds (FRED `DFF`): >25 bp below = easing, >25 bp above = tightening |
| VIX, equities trend | FRED `VIXCLS`, `SP500` |
| PDI price & NAV | CEFConnect pricing history (Yahoo Finance fallback for price) |

These are worked out from the data automatically:
- **4-week trends**, with noise thresholds of ±15 bp for OAS and HY yield, ±10 bp for Treasuries, ±1 pt for the discount, ±1% for NAV and ±2% for the S&P 500
- **OAS trend age**, measured as weeks since the 12-week high (or low)
- **Lower highs**, meaning the last 3 weekly OAS highs each fell

No API keys are required, but FRED often blocks GitHub's servers. For reliable HY OAS and HY yield data, add a free FRED API key as a repository secret named `FRED_API_KEY` (Settings → Secrets and variables → Actions). Treasury yields, VIX, the S&P 500, price and NAV have non-FRED backups, and any series that fails keeps the previous run's data. If a source fails, the page marks it and keeps your manual value. Distribution coverage, leverage and the historical premium stay manual. The bundled `public/data.json` holds **sample data** until the first workflow run replaces it. You can also trigger a run yourself under **Actions → Fetch data and deploy → Run workflow**.

Note: FRED publishes ICE BofA data with about a 1-day lag. CEFConnect usually posts NAV after the close.

## Run locally

```bash
npm install
npm run fetch-data   # optional: pull live data into public/data.json
npm run dev
```

## Deploy to GitHub Pages

1. Create a new GitHub repository and push this folder to its `main` branch:
   ```bash
   git init
   git add .
   git commit -m "PDI tracker"
   git branch -M main
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
2. In the repo, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds and publishes on every push to `main`. Your site will be at `https://<you>.github.io/<repo>/`.

The Vite config uses `base: './'`, so it works under any repository name without changes.

## Quick-update syntax

Separate items with commas, semicolons, "and" or new lines:

```
2Y yield dropped 10 bps, HY OAS jumped 20 bps, PDI price is $13.15, NAV is $14.25
10Y at 4.05%; HY effective yield fell 15 bps; VIX 24; fed pause
OAS narrowing for 4 weeks with lower highs; stocks choppy; discount narrowing
spreads tightened to 310 bps and PDI up 1.5%
```

## Tuning the rules

All calculations, the parser and the regime rules live in `src/engine.js` as plain functions. Thresholds (VIX levels, the 3-week OAS rule, coverage bands, discount bands) are easy to adjust there.

## Multi-agent credit intelligence (Agents section)

`src/agents/` holds 18 agents (11 specialists and 7 helpers) that each investigate PDI from one perspective, using only the data they declare:

| # | Agent | Looks at |
|---|---|---|
| 1 | Credit market regime | HY, CCC, BB, IG, EM spreads; stress indexes; loans vs bonds |
| 2 | Credit spread reversal | 20/60/90-day changes, percentiles, acceleration, volatility, exhaustion |
| 3 | PDI portfolio analyst | PDI's reported allocation mapped to each segment's market data |
| 4 | Interest rate analyst | Fed funds, SOFR, 2Y/10Y, real yields, breakevens, MOVE |
| 5 | Mortgage credit analyst | Mortgage spread, home prices, delinquencies, agency MBS |
| 6 | NAV and valuation | Premium/discount, z-scores, price vs NAV, moving averages, total return |
| 7 | Distribution sustainability | Verified NII, coverage, UNII, return of capital, borrowing cost |
| 8 | Leverage and funding | Leverage, carry, liquidity (VIX term structure, NFCI, volume) |
| 9 | Technical reversal | RSI, MACD, 20/50/100/200-day averages, Bollinger, volume, relative strength |
| 10 | Macro and news | Sahm rule, claims, CPI, bank stocks; Fed press releases and PDI's SEC filings |
| 11 | Stress testing | Spread, rate, financing, default and NAV shocks |
| Helpers | Conflict detector, Early warning, Historical patterns, Skeptic | |
| Chief | `cio.js` | Challenge round, Credit Health and Reversal Conditions scores, alerts, history, accuracy |

How it runs: (1) each agent investigates independently through a restricted, point-in-time view of the shared store (`store.js`);
(2) in the challenge round agents dispute each other's conclusions with their own evidence and the chief rules on each challenge,
lowering the confidence of agents whose conclusions were successfully challenged; (3) the chief combines the reports, counting
agents that share data as one vote. `facts.js` holds figures from PIMCO reports and SEC filings, with sources and dates; update it
after each report. `backtest.js` replays a long-history version of the reversal logic weekly since 2008 using `public/history.json`.

Run `npm test` for the unit tests.

## Data integrity, track record and ledger

- **Cross-checks:** every run compares Treasury yields with the US Treasury's own file, PDI's price with Stooq, VIX and the S&P 500 with Yahoo, and the junk yield with spread + Treasury. Each figure gets a status: verified, single source, stale, conflict, unusual move or missing. Figures carried over from a failed download keep their original date and are marked stale.
- **New agents:** the Data quality auditor challenges conclusions built on weak figures, the Outside view agent supplies base rates (how often PDI beats cash anyway), and the Referee downgrades agents whose past record or ablation result is poor.
- **Calls:** defined in `src/agents/calls.js` and graded on PDI total return (with distributions) versus SOFR cash after 20, 60 and 120 trading days.
- **Evaluation** (`npm run evaluate`, runs in CI): a weekly replay with point-in-time data, calibration, per-agent ablation, and long-history walk-forward and held-out tests against buy-and-hold, a 40-week trend rule, discount-only and spread-only rules, with 0.10% per switch. Output: `public/evaluation.json`.
- **Ledger:** each run appends today's call to `ledger.json` with a SHA-256 hash chain and commits it, with `audit.json`, to the `data` branch. The site re-verifies the chain in the browser.

## Bottom finder

`src/agents/bottom.js`: a weekly rule that signals when at least 3 of 4 signs appear within 4 weeks: Baa spread easing from a stressed level, the VIX falling 20%+ from a spike above 25, the St. Louis Fed stress index easing from above 1, and PDI's total return bouncing 3%+ after a 7%+ fall. Settings were chosen on HYG 2007–2019 and tested on HYG 2020–2026 and on PDI 2012–2026. Every daily ledger entry records how many signs are showing.
