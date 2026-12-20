// ---------------------------------------------------------------------------
// Fund facts that don't arrive through the daily feed. Every number here was
// read from a filing or report and carries its source and date. Agents treat
// these as reported facts and flag them as stale when they age.
// Update after each PIMCO report; never fill a gap with a guess.
// ---------------------------------------------------------------------------
const NCSR = 'https://www.sec.gov/Archives/edgar/data/0001510599/000119312526382436/d116242dncsr.htm';

export const FUND_FACTS = {
  inception: { value: '2012-05-25', source: 'Fidelity fund profile (inception date)', asOf: '2012-05-25' },
  fiscalYear: {
    asOf: '2026-06-30', source: 'PIMCO N-CSR annual report, Financial Highlights', url: NCSR,
    nii: 1.86, niiPrior: 2.12, // net investment income per share
    distFromNii: 1.85, roc: 0.80, rocPrior: 0.52, totalDist: 2.65, // per share
    navStart: 16.93, navEnd: 15.94,
    expenseRatio: 3.79, expenseRatioPrior: 4.46, // incl. interest, % of avg net assets
    interestExpense: 156.748, totalIncome: 1086.737, // $ millions
    interestRatio: 2.16, // interest on borrowings, % of net assets
    repoShare: 31.92, repoCost: 4.53, // avg reverse repos % of total managed assets; weighted avg rate %
    netAssets: 7523.682, // $ millions, June 30 2026
    // Annual reports reach shareholders within 60 days of period end; treat as public 70 days after
    publishedBy: '2026-09-08',
  },
  unii: {
    asOf: '2026-09-30', coverage3m: 70.39, coverageFytd: 70.43, uniiPerShare: -0.19, niiMonthly: 0.1552,
    source: "PIMCO UNII report (Sep 30, 2026), as reported by a secondary source; check PIMCO's site for the latest",
    secondary: true,
    publishedBy: '2026-11-05', // UNII reports appear a few weeks after month end; conservative
  },
  leverage: { value: 36.6, asOf: '2026-12-18', source: 'CEFConnect (total % of portfolio effectively leveraged)' },
  allocation: {
    asOf: '2026-06-30', source: 'PIMCO N-CSR annual report (% of investments)', url: NCSR,
    slices: { nonAgencyMbs: 25.5, loans: 23.5, corporate: 17.0, abs: 10.0, shortTerm: 9.8, sovereign: 6.0, preferred: 3.6, common: 2.9, other: 1.7 },
  },
  // Not verified from a primary source, so agents report these as missing
  missing: [
    'Credit-quality breakdown (AAA…CCC) of PDI holdings',
    'Monthly Section 19(a) return-of-capital estimates',
    'Prepayment speeds and non-agency mortgage spreads',
    'Distress ratio (share of bonds 1,000+ bp over Treasuries), new-issue volume, rating downgrades (paid data)',
  ],
};

// Federal Reserve, Nov 12 2026: revised tentative 2027 FOMC schedule.
// Oct 26-27 is a strategy meeting with no policy decision.
export const FOMC_2027 = [
  ['2027-01-27', true], ['2027-03-17', true], ['2027-04-28', true], ['2027-06-09', true],
  ['2027-07-28', true], ['2027-09-15', true], ['2027-10-27', false], ['2027-11-17', true],
];
export const FOMC_SOURCE = 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm';

export const daysSince = (iso, t) => Math.round((t - new Date(iso + 'T00:00:00Z').getTime()) / 864e5);
