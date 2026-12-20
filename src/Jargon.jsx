import React, { useEffect, useRef, useState } from 'react';

// ---------------------------------------------------------------------------
// Plain-English jargon buster.
// <Gloss> walks the text inside it and turns finance terms into dotted-underlined
// words. Tap or click one to see a one-line explanation. Each term is marked only
// the first time it appears inside a <Gloss> block, to keep the page readable.
// ---------------------------------------------------------------------------
// [pattern, label, plain-English meaning]
export const TERMS = [
  [/\bbasis points?\b|\bbp\b/, 'bp (basis point)', 'One hundredth of a percentage point. 100 bp = 1%. So "+25 bp" means 4.00% became 4.25%.'],
  [/\bOAS\b/, 'OAS (credit spread)', 'The extra interest junk bonds pay compared with safe US government bonds. When it rises, lenders are nervous; when it falls, they are relaxed.'],
  [/\b(credit )?spreads?\b/i, 'Spread', 'The extra interest a risky borrower pays over the US government. Wider spreads = more fear and falling bond prices; narrower = calmer markets.'],
  [/\bjunk[- ]bonds?\b|\bjunk\b|\bhigh[- ]yield\b|\bHY\b/i, 'Junk bonds (high yield)', 'Bonds from companies with weaker credit. They pay more interest because they are more likely to default. A big part of what PDI owns or tracks.'],
  [/\bCCC\b/, 'CCC-rated', 'The riskiest grade of junk bond: borrowers with a real chance of default. They usually crack first in a downturn and bounce first in a recovery.'],
  [/\bBB\b/, 'BB-rated', 'The safest grade of junk bond, just below investment grade.'],
  [/\binvestment[- ]grade\b|\bIG\b/i, 'Investment grade', 'Bonds from financially strong companies (rated BBB or better). If these start to weaken too, stress is spreading beyond risky borrowers.'],
  [/\bNAV\b/, 'NAV (net asset value)', 'What everything PDI owns is worth, per share. The market price can be higher (a premium) or lower (a discount).'],
  [/\bpremium\b/i, 'Premium', 'When PDI’s share price is above what its holdings are worth (NAV). You pay more than $1 for $1 of assets.'],
  [/\bdiscount\b/i, 'Discount', 'When PDI’s share price is below what its holdings are worth (NAV). A −6% discount means paying about $0.94 for $1 of assets.'],
  [/\bdistributions?\b|\bpayouts?\b/i, 'Distribution', 'The cash PDI pays shareholders every month, like a dividend.'],
  [/\bcoverage\b/i, 'Coverage', 'How much of the monthly payout the fund actually earns from interest. 100% = fully earned; 70% = it earns 70 cents for every dollar it pays out.'],
  [/\bUNII\b|\bundistributed (net investment )?income\b/i, 'UNII', 'Undistributed net investment income: earned income saved up and not yet paid out. A negative number means the fund has paid out more than it earned.'],
  [/\breturn of capital\b|\bROC\b/i, 'Return of capital', 'Part of a payout that is your own money handed back rather than earnings. Too much of it shrinks the fund over time.'],
  [/\bnet investment income\b|\bNII\b/i, 'Net investment income', 'Interest and dividends the fund earns, minus its costs. This is what can pay the distribution without eating into capital.'],
  [/\bleverage[ds]?\b/i, 'Leverage', 'Borrowed money PDI invests on top of shareholders’ money. It boosts income but makes both gains and losses bigger.'],
  [/\bcarry\b/i, 'Carry', 'The profit from borrowing at one rate and investing at a higher one. If borrowing gets more expensive, carry shrinks.'],
  [/\bSOFR\b/, 'SOFR', 'Secured Overnight Financing Rate: the short-term interest rate PDI’s borrowing resets off. It moves with the Fed’s rate.'],
  [/\bfed funds\b|\bFed rate\b/i, 'Fed funds rate', 'The short-term interest rate the Federal Reserve sets. It drives borrowing costs across the economy.'],
  [/\bFOMC\b/, 'FOMC', 'The Federal Reserve committee that sets interest rates. It meets eight times a year.'],
  [/\bthe Fed\b|\bFed\b/, 'The Fed', 'The Federal Reserve, the US central bank. It raises rates to fight inflation and cuts them to support the economy.'],
  [/\b2Y\b|\b2-year Treasury\b/i, '2-year Treasury', 'The interest rate on 2-year US government bonds. It shows where markets expect the Fed’s rate to go.'],
  [/\b10Y\b|\b10-year Treasury\b/i, '10-year Treasury', 'The interest rate on 10-year US government bonds. It reflects the longer-term outlook for growth and inflation.'],
  [/\bTreasur(y|ies)\b/, 'Treasuries', 'US government bonds, treated as the safe benchmark that other borrowers are compared with.'],
  [/\b2s10s\b|\byield curve\b|\bcurve\b/i, 'Yield curve', 'The gap between long-term and short-term interest rates (here 10-year minus 2-year). A normal curve slopes upward.'],
  [/\bbull steepen\w*|\bbear steepen\w*|\bbull flatten\w*|\bbear flatten\w*/i, 'Steepener / flattener', '“Bull” means rates are falling, “bear” rising. Bull steepener = short rates falling fastest (usually good for PDI); bear steepener = long rates rising (bad for bond values).'],
  [/\breal (yields?|rates?)\b|\bTIPS\b/i, 'Real yield', 'Interest rate after subtracting expected inflation, from inflation-protected Treasuries (TIPS).'],
  [/\bbreakevens?\b|\binflation expectations\b/i, 'Inflation expectations', 'How much inflation bond markets expect over the next 10 years.'],
  [/\bMOVE\b/, 'MOVE index', 'A gauge of how wildly interest rates are swinging: the bond market’s version of the VIX.'],
  [/\bVIX3M\b/, 'VIX3M', 'Expected stock-market swings over the next 3 months. Compared with the VIX to see whether fear is short-term panic.'],
  [/\bVIX\b/, 'VIX', 'The stock market’s “fear gauge”. Under 20 is calm; above 30 is panic.'],
  [/\bterm structure\b|\bfear curve\b|\bVIX curve\b/i, 'Fear curve', 'Short-term fear (VIX) vs 3-month fear (VIX3M). When short-term fear is higher, investors are panicking right now.'],
  [/\bNFCI\b|\bChicago Fed\b/, 'Chicago Fed conditions (NFCI)', 'How easy it is to borrow across the financial system. Above 0 = tighter than usual; below 0 = looser.'],
  [/\bSt\. Louis Fed( stress)?\b|\bstress index\b|\bSTLFSI\b/i, 'Financial stress index', 'The St. Louis Fed’s measure of strain in financial markets. 0 is normal; above 0 means more stress than usual.'],
  [/\bSahm\b/, 'Sahm rule', 'A recession warning based on the unemployment rate. A reading of 0.50 or more has marked the start of past recessions.'],
  [/\bCPI\b/, 'CPI', 'Consumer Price Index: the main measure of US inflation.'],
  [/\bjobless claims\b|\binitial claims\b|\bclaims\b/i, 'Jobless claims', 'The number of people filing for unemployment benefits each week. Rising claims mean layoffs are picking up.'],
  [/\bdelinquenc(y|ies)\b/i, 'Delinquencies', 'Loans where the borrower is behind on payments. Rising delinquencies come before defaults.'],
  [/\bdefaults?\b/i, 'Default', 'When a borrower fails to pay what it owes. Bond investors then recover only part of their money.'],
  [/\bnon-agency\b/i, 'Non-agency mortgages', 'Home-loan bonds with no government guarantee. If borrowers stop paying, investors like PDI take the loss. PDI’s biggest holding.'],
  [/\bagency mortgage\w*|\bMBS\b/i, 'Agency mortgage bonds', 'Home-loan bonds guaranteed by government-backed agencies, so default risk is low; their prices move mainly with interest rates.'],
  [/\basset-backed\b|\bABS\b/, 'Asset-backed bonds', 'Bonds backed by pools of loans such as car loans or credit cards.'],
  [/\bcommercial real estate\b|\bCRE\b/, 'Commercial real estate', 'Offices, stores, warehouses and apartments owned as investments. Loans on them are part of PDI’s mortgage holdings.'],
  [/\bemerging[- ]market\w*|\bEM\b/, 'Emerging markets', 'Developing countries such as Brazil or Mexico. Their bonds pay more and react strongly to global stress.'],
  [/\bloans?\b/i, 'Loans', 'Here: floating-rate loans to companies with weaker credit (leveraged loans). Their interest resets with short-term rates.'],
  [/\bHYG\b|\bJNK\b/, 'HYG / JNK', 'The two biggest junk-bond funds traded like stocks. Their prices show how junk bonds are doing day to day.'],
  [/\bBKLN\b/, 'BKLN', 'A traded fund that holds leveraged loans.'],
  [/\bMBB\b/, 'MBB', 'A traded fund that holds government-guaranteed mortgage bonds.'],
  [/\bS&P 500\b/, 'S&P 500', 'An index of 500 large US companies, used as the main gauge of the stock market.'],
  [/\bBaa\b/, 'Baa spread', 'Moody’s measure of how much medium-quality companies pay over Treasuries. Used here because its history goes back decades.'],
  [/\bz-score\b|\bstandard deviations?\b/i, 'Z-score', 'How unusual a number is versus its own history. 0 = average; −2 or +2 = something you’d see only about 1 time in 20.'],
  [/\bpercentile\b/i, 'Percentile', 'Where today ranks in history. The 80th percentile means higher than 80% of past readings.'],
  [/\bRSI\b/, 'RSI', 'A 0–100 momentum gauge. Under 30 means a price has fallen fast (“oversold”); over 70 means it has risen fast (“overbought”).'],
  [/\bMACD\b/, 'MACD', 'A momentum indicator that compares short- and long-term price trends to spot when a trend is speeding up or fading.'],
  [/\bBollinger\b/i, 'Bollinger bands', 'A price range around the recent average. Near the bottom of the band = price is low versus its recent norm.'],
  [/\b(\d+)-day (moving )?average\b|\bmoving averages?\b/i, 'Moving average', 'The average price over the last so many trading days. Price above its average suggests an uptrend; below suggests a downtrend.'],
  [/\bbullish divergence\b|\bdivergence\b/i, 'Divergence', 'When price makes a new low but momentum doesn’t. It can mean sellers are running out of steam.'],
  [/\bmomentum\b/i, 'Momentum', 'Whether a price has been moving strongly in one direction recently.'],
  [/\bvolatility\b/i, 'Volatility', 'How much a price swings up and down. Higher volatility = bigger, less predictable moves.'],
  [/\bdrawdown\b|\bworst drop\b/i, 'Drawdown', 'The biggest fall from a previous high before recovering.'],
  [/\btotal return\b/i, 'Total return', 'Price change plus the payouts received. For PDI, payouts are a large part of the return.'],
  [/\bex-date\b/i, 'Ex-date', 'The date you must own shares by to get that month’s payout. The price usually drops by the payout amount that day.'],
  [/\breverse repo\w*/i, 'Reverse repo', 'Short-term borrowing secured by bonds the fund owns. PDI’s main way of borrowing.'],
  [/\bduration\b/i, 'Duration', 'How sensitive a bond’s price is to rate changes. Duration 3.5 means roughly −3.5% in price for each 1-point rise in rates or spreads.'],
  [/\bcapitulation\b/i, 'Capitulation', 'A wave of panic selling when investors give up. It often happens near a bottom.'],
  [/\btax-loss selling\b/i, 'Tax-loss selling', 'Selling losing investments near year-end to cut taxes. It can push prices down in November and December for reasons unrelated to the fund.'],
  [/\bclosed-end fund\b/i, 'Closed-end fund', 'A fund with a fixed number of shares that trade on the stock exchange, so the price can differ from the value of its holdings.'],
  [/\bN-CSR\b|\bsemiannual report\b|\bannual report\b/i, 'Fund report', 'PIMCO’s official financial report for PDI, filed with the SEC. It lists holdings, income and expenses.'],
  [/\bbacktest\w*/i, 'Backtest', 'Testing rules on past data to see how they would have done. Past results don’t guarantee future ones.'],
  [/\bliquidity\b/i, 'Liquidity', 'How easily things can be bought or sold without moving the price. In a panic, liquidity dries up.'],
  [/\bexhaustion\b/i, 'Exhaustion', 'When a selloff runs out of sellers: spreads peak at stressed levels, then start narrowing.'],
  [/\bregime\b/i, 'Regime', 'This tool’s overall label for current conditions: worsening, mixed, or improving.'],
  [/\bvolatility targeting\b/i, 'Volatility targeting', 'Holding less when prices swing wildly and more when they are calm, so risk stays roughly steady.'],
  [/\bfalling[- ]knife\b/i, 'Falling knife', 'Buying something while it is still dropping fast. The rule limits buying until the drop slows.'],
  [/\bpendulum\b/i, 'Pendulum rule', 'When markets look complacent (spreads very low) or PDI looks expensive, the rules hold back, because good times tend to swing back the other way.'],
  [/\bfiscal[- ]year\b/i, 'Fiscal year', 'The fund’s accounting year. PDI’s runs from July 1 to June 30.'],
  [/\btax-basis\b/i, 'Tax basis', 'How the payout is classified for taxes: income, capital gains, or return of your own money.'],
  [/\bbank (stocks?|index)\b|\bKBW\b/i, 'Bank stocks', 'Share prices of large US banks (KBW bank index). Sharp falls can signal stress in the financial system.'],
  [/\bsimilarity\b/i, 'Similarity', 'How closely today’s conditions match a past date across 8 indicators. 100 = identical, 0 = nothing alike. Not a probability.'],
  [/\bconfidence\b/i, 'Confidence', 'How complete, fresh and consistent the evidence behind a conclusion is: data coverage, data age and how much the agents agree. It is NOT the chance of being right. 80% confidence does not mean an 80% chance PDI goes up.'],
  [/\bSharpe( ratio)?\b/i, 'Sharpe ratio', 'Return earned above cash for each unit of ups and downs. Higher is better. Below 0 means the approach did worse than simply holding cash.'],
  [/\bwalk-forward\b/i, 'Walk-forward test', 'Choose the settings using only past years, apply them to the next year, then repeat. It stops a test from using knowledge of the future.'],
  [/\bheld-out\b|\bhold-out\b/i, 'Held-out period', 'A stretch of data kept aside and never used to design or tune anything, then used once as a fair exam.'],
  [/\bin-sample\b/i, 'In-sample', 'Tested on the same period the method was built on. Results look better than they will be in real life.'],
  [/\bablation\b/i, 'Ablation', 'Removing one piece at a time and re-running the test, to see whether that piece actually helps.'],
  [/\bcalibrat\w*/i, 'Calibration', 'Whether scores mean what they say: higher scores should really be followed by better outcomes more often.'],
  [/\bbase rate\b/i, 'Base rate', 'How often something happens anyway. If PDI beats cash 70% of the time regardless, a forecaster needs to do better than 70% to add anything.'],
  [/\bprecision\b/i, 'Precision', 'Of the times the system said “constructive”, the share that turned out right.'],
  [/\bfalse alarms?\b|\bfalse positives?\b/i, 'False alarm', 'A constructive call that was followed by PDI doing worse than cash.'],
  [/\bledger\b/i, 'Prediction ledger', 'A permanent list of every daily call, written before the outcome is known. Each entry is locked to the one before it with a fingerprint, so past entries cannot be quietly edited.'],
  [/\b(SHA-256 )?hash\b|\bfingerprint\b/i, 'Fingerprint (hash)', 'A short code computed from the exact contents of a record. Change even one character and the code changes completely, which exposes tampering.'],
  [/\bcross-check\w*|\bsecond source\b/i, 'Cross-check', 'Comparing a number with an independent source to catch download errors.'],
  [/\bstale\b/i, 'Stale', 'Not updated on the latest market day, usually because a download failed.'],
  [/\bbreadth\b/i, 'Breadth', 'How many investments are rising, not just the average. A healthy recovery lifts most of them.'],
  [/\bcontagion\b/i, 'Contagion', 'Trouble spreading from one market to others.'],
  [/\bstress test\w*/i, 'Stress test', 'A “what if” calculation: how much damage a specific bad scenario would do.'],
];

const SKIP = new Set(['svg', 'input', 'textarea', 'select', 'option', 'button', 'a', 'h1', 'h2', 'h3', 'h4', 'th', 'code', 'label']);
const COMBINED = new RegExp(TERMS.map(([re]) => `(${re.source})`).join('|'), 'gi');

const EXACT = TERMS.map((t) => [new RegExp(`^(?:${t[0].source})$`, t[0].flags.replace('g', '')), t]);
function termFor(match) {
  for (const [re, t] of EXACT) if (re.test(match)) return t;
  return null;
}

function Term({ text, label, def }) {
  return (
    <span className="gl-term" role="button" tabIndex={0} aria-label={`${text}: ${def}`}
      onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('gloss', { detail: { label, def, rect: e.currentTarget.getBoundingClientRect() } })); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }}>
      {text}
    </span>
  );
}

function glossString(str, seen, keyBase) {
  const out = [];
  let last = 0, k = 0;
  COMBINED.lastIndex = 0;
  let m;
  while ((m = COMBINED.exec(str))) {
    const t = termFor(m[0]);
    if (!t || seen.has(t[1])) continue;
    seen.add(t[1]);
    if (m.index > last) out.push(str.slice(last, m.index));
    out.push(<Term key={`${keyBase}-${k++}`} text={m[0]} label={t[1]} def={t[2]} />);
    last = m.index + m[0].length;
  }
  if (!out.length) return str;
  if (last < str.length) out.push(str.slice(last));
  // One wrapper span keeps the sentence together inside flex/grid layouts
  return <span key={keyBase} className="gl-run">{out}</span>;
}

function walk(node, seen, key = 'g') {
  if (typeof node === 'string') return glossString(node, seen, key);
  if (Array.isArray(node)) return node.map((n, i) => walk(n, seen, `${key}.${i}`));
  if (!React.isValidElement(node)) return node;
  const type = node.type;
  if (typeof type === 'string' && SKIP.has(type)) return node;
  if (node.props?.['data-nogloss'] || node.props?.className?.includes?.('nogloss')) return node;
  if (node.props?.children == null) return node;
  // Each card or panel is its own block, so terms are explained again in every card
  const cls = typeof node.props.className === 'string' ? node.props.className : '';
  const s2 = /\b(panel|ai-agent|metric|term|ai-alert|ai-debate-row|regime-card|card)\b/.test(cls) ? new Set() : seen;
  return React.cloneElement(node, undefined, ...[].concat(walk(node.props.children, s2, key)));
}

// Wrap any block of text. `seen` is per block, so each term is underlined once per block.
export function Gloss({ children }) {
  const seen = new Set();
  return <>{walk(children, seen)}</>;
}

// One shared popover for the whole page
export function GlossTip() {
  const [tip, setTip] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    const open = (e) => setTip(e.detail);
    const close = (e) => { if (!ref.current || !ref.current.contains(e.target)) setTip(null); };
    const esc = (e) => { if (e.key === 'Escape') setTip(null); };
    const scroll = () => setTip(null);
    window.addEventListener('gloss', open);
    document.addEventListener('click', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', scroll, { passive: true });
    return () => { window.removeEventListener('gloss', open); document.removeEventListener('click', close); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', scroll); };
  }, []);
  if (!tip) return null;
  const W = Math.min(300, window.innerWidth - 24);
  const left = Math.max(12, Math.min(tip.rect.left, window.innerWidth - W - 12));
  const below = tip.rect.bottom + 8;
  const top = below + 140 > window.innerHeight ? Math.max(12, tip.rect.top - 8 - 130) : below;
  return (
    <div ref={ref} className="gl-tip" role="tooltip" style={{ left, top, width: W }}>
      <b>{tip.label}</b>
      <p>{tip.def}</p>
    </div>
  );
}

// Plain list of every term found in some text, with its meaning, so readers don't have to tap
export function termsIn(texts) {
  const found = new Map();
  for (const t of [].concat(texts).filter(Boolean)) {
    COMBINED.lastIndex = 0;
    let m;
    while ((m = COMBINED.exec(String(t)))) { const x = termFor(m[0]); if (x && !found.has(x[1])) found.set(x[1], x[2]); }
  }
  return [...found.entries()];
}
export function Defs({ texts, title = 'What these words mean', open = false }) {
  const list = termsIn(texts);
  if (!list.length) return null;
  return (
    <details className="gl-defs nogloss" open={open}>
      <summary>{title} ({list.length})</summary>
      <dl>{list.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    </details>
  );
}
