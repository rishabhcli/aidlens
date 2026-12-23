// Monte Carlo outcome simulation. Deterministic for a given seed. Money math lives in loans.js.
import { balanceAtRepayment, standardPlan, simulateRepayment, monthlyPayment, resolveRates } from './loans.js';

// Lognormal sigma for a graduate's earnings relative to the program median.
// Derived from College Scorecard institution-level earnings (data/earnings_dispersion.json, sigmaP6):
// median over predominantly-bachelor's institutions of ln(P75/P25) / (2 * 0.6745), P6 = 6 years after entry.
// Those percentiles cover all entrants (completers and non-completers), so this likely overstates the spread among graduates.
export const DEFAULT_SIGMA = 0.5543;
// MODELING ASSUMPTIONS, not Scorecard figures:
export const GROWTH_AFTER_YEAR4 = 0.03; // yearly raise after year 4 of work
export const GROWTH_DEFAULT = 0.03; // yearly raise if only one earnings point exists for the program
const YEARS_MODELED = 30; // RAP's maximum repayment period

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normalGen(rand) {
  let spare = null;
  return function () {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u === 0) u = rand();
    const v = rand();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v);
  };
}
export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
const r2 = (x) => Math.round(x * 100) / 100;

/** Median earnings by year of work (index 0 = year 1 after completion) from the program's Scorecard earnings. */
export function medianIncomePath(program, years = YEARS_MODELED, opts = {}) {
  const e1 = program?.earn1yr > 0 ? program.earn1yr : null, e4 = program?.earn4yr > 0 ? program.earn4yr : null;
  const g5 = opts.growthAfter4 ?? GROWTH_AFTER_YEAR4, gd = opts.growthDefault ?? GROWTH_DEFAULT;
  if (!e1 && !e4) throw new Error('AidLens: program has no earnings data');
  let y1, g14;
  if (e1 && e4) { y1 = e1; g14 = Math.pow(e4 / e1, 1 / 3) - 1; }
  else if (e1) { y1 = e1; g14 = gd; }
  else { y1 = e4 / Math.pow(1 + gd, 3); g14 = gd; }
  const path = [];
  for (let y = 1; y <= years; y++) path.push(y <= 4 ? y1 * Math.pow(1 + g14, y - 1) : path[3] * Math.pow(1 + g5, y - 4));
  return { path, y1, g14, usedBoth: !!(e1 && e4) };
}

/**
 * simulateOutcome({summary, years, program, nSims, seed, plan, dependents, rates, rap, sigma})
 *  summary  : output of summarizeLetter (annual loans by type). years: years the annual loans are borrowed (default 4).
 *  program  : {earn1yr, earn4yr, title?} from getPrograms().
 *  plan     : 'standard' (default, Tiered Standard) or 'rap' decides which plan the top-level numbers describe; both are always returned in `plans`.
 * Returns {debt, medianMonthly, p90Monthly, shareOver10pctIncome, histogram:[{x, n}], assumptions:[...], ...}.
 * Monthly figures are the first-year payment on the student's own loans (federal student + private), in dollars; Parent PLUS is returned separately as parentPlusMonthly. Under 'standard' the payment is fixed,
 * so p90Monthly equals medianMonthly; the spread shows up in the burden figures and in plans.rap.
 * histogram: x is the lower edge of a bin of first-year payment as a percent of gross income (see histogramUnit); histogramDollars is the same in dollars.
 */
export function simulateOutcome({ summary, years = 4, program, nSims = 5000, seed = 20261225, plan = 'standard', dependents = 0, rates, rap, sigma = DEFAULT_SIGMA, growthAfter4, bins = 20 } = {}) {
  const annual = summary?.loans || {};
  const bal = balanceAtRepayment({ annualLoans: annual, years, rates });
  const R = resolveRates(rates);
  const { path: medPath, y1, g14, usedBoth } = medianIncomePath(program, YEARS_MODELED, { growthAfter4 });
  const rand = mulberry32(seed), normal = normalGen(rand);

  // Fixed pieces that do not depend on income.
  const federalStudent = bal.byType.sub + bal.byType.unsub;
  const principalStudent = (annual.sub || 0) * years + (annual.unsub || 0) * years;
  const studentApr = federalStudent > 0 ? (bal.byType.sub * R.sub.aprPct + bal.byType.unsub * R.unsub.aprPct) / federalStudent : 0;
  const stdStudent = standardPlan(federalStudent, studentApr, { principal: principalStudent, rap });
  const stdPlus = standardPlan(bal.byType.parentPlus, R.parentPlus.aprPct, { principal: (annual.parentPlus || 0) * years, rap });
  const privMonthly = bal.byType.private > 0 ? monthlyPayment(bal.byType.private, R.private.aprPct, 10) : 0;
  // The 10%-of-income test covers the student's own loans. Parent PLUS is the parent's debt, reported separately.
  const fixedOther = privMonthly; // student's private loans, paid the same way under either plan
  const stdTotalMonthly = stdStudent.monthly + fixedOther;
  const parentPlusMonthly = r2(stdPlus.monthly);
  const privTotalPaid = privMonthly * 120;
  const plusTotalPaid = stdPlus.totalPaid;

  const firstRap = [], firstStd = [], burdenRap = [], burdenStd = [], totalRap = [], forgivenRap = [];
  let nForgiven = 0, nOverStd = 0, nOverRap = 0;
  for (let i = 0; i < nSims; i++) {
    const f = Math.exp(sigma * normal());
    const incomePath = medPath.map((m) => m * f);
    const income1 = incomePath[0];
    const rr = federalStudent > 0
      ? simulateRepayment({ balance: federalStudent, aprPct: studentApr, incomePath, plan: 'rap', dependents, rap })
      : { monthlyByYear: [0], totalPaid: 0, forgiven: 0 };
    const rapMonth = (rr.monthlyByYear[0] || 0) + fixedOther;
    firstRap.push(rapMonth); firstStd.push(stdTotalMonthly);
    burdenRap.push(rapMonth * 12 / income1); burdenStd.push(stdTotalMonthly * 12 / income1);
    if (rapMonth * 12 > 0.1 * income1) nOverRap++;
    if (stdTotalMonthly * 12 > 0.1 * income1) nOverStd++;
    totalRap.push(rr.totalPaid + plusTotalPaid + privTotalPaid);
    if (rr.forgiven > 0) { nForgiven++; forgivenRap.push(rr.forgiven); }
  }
  const sortNum = (a) => a.slice().sort((x, y) => x - y);
  const stats = (monthly, burden, over, extra = {}) => {
    const s = sortNum(monthly), b = sortNum(burden);
    return { medianMonthly: r2(percentile(s, 0.5)), p10Monthly: r2(percentile(s, 0.1)), p90Monthly: r2(percentile(s, 0.9)), medianBurdenPct: r2(percentile(b, 0.5) * 100), p90BurdenPct: r2(percentile(b, 0.9) * 100), shareOver10pctIncome: Math.round((over / nSims) * 10000) / 10000, ...extra };
  };
  const plans = {
    rap: stats(firstRap, burdenRap, nOverRap, { medianTotalPaid: r2(percentile(sortNum(totalRap), 0.5)), shareWithForgiveness: Math.round((nForgiven / nSims) * 10000) / 10000, parentPlusMonthly, medianForgiven: nForgiven ? r2(percentile(sortNum(forgivenRap), 0.5)) : 0, studentLoansOnRap: r2(federalStudent) }),
    standard: stats(firstStd, burdenStd, nOverStd, { totalPaid: r2(stdStudent.totalPaid + stdPlus.totalPaid + privTotalPaid), termYearsStudent: stdStudent.years, termYearsParentPlus: stdPlus.years, parentPlusMonthly }),
  };
  const chosen = plan === 'rap' ? firstRap : firstStd;
  const chosenBurden = (plan === 'rap' ? burdenRap : burdenStd).map((b) => b * 100);
  const hist = histogram(chosenBurden, bins);
  const histDollars = histogram(chosen, bins);
  const top = plans[plan === 'rap' ? 'rap' : 'standard'];

  const assumptions = [
    `Seeded random draws (mulberry32, seed ${seed}, ${nSims} simulations): the same inputs always give the same output.`,
    `Earnings: lognormal around the program median. Each simulated graduate gets one multiplier exp(sigma x z), z standard normal, sigma = ${sigma}, applied to every year of work. Median is preserved.`,
    `sigma ${sigma} is the median over bachelor's-granting institutions of ln(P75/P25)/(2 x 0.6745) from Scorecard institution earnings (6 years after entry). It covers all entrants, not just graduates, so it likely overstates the spread among graduates.`,
    usedBoth
      ? `Median earnings: year 1 = Scorecard earnings 1 year after completion ($${Math.round(y1).toLocaleString('en-US')}), growing ${(g14 * 100).toFixed(1)}% a year to Scorecard earnings 4 years after completion; ${(growthAfter4 ?? GROWTH_AFTER_YEAR4) * 100}% a year after year 4 (modeling assumption, not a Scorecard figure).`
      : `Only one Scorecard earnings point exists for this program, so median earnings grow ${GROWTH_DEFAULT * 100}% a year (modeling assumption, not a Scorecard figure).`,
    `Loans: each year's amounts are borrowed for ${years} years, disbursed at the start of the year. Subsidized loans accrue no interest in school or the ${R.sub.graceMonths}-month grace period; unsubsidized and PLUS accrue simple interest, which is added to the balance at repayment start. Origination fees are deducted from disbursements, so the balance owed is the amount borrowed.`,
    `Rates and RAP rules come from data/rates.json and data/rap.json (studentaid.gov, 34 CFR 685.209 and 685.208).`,
    `RAP applies to the federal student loans only (Parent PLUS is not eligible); payment uses prior-year income, year 1 uses year-1 income, ${dependents} dependent(s). Interest not covered by the payment is waived and principal match is applied; balance after 30 years is forgiven (forgiven amounts may be taxable).`,
    `Tiered Standard applies to each borrower's federal balance separately (student, parent) with the term set by principal. Private loans (if any) are repaid over 10 years at an assumed ${R.private.aprPct}% APR that is a placeholder, not an official figure.`,
    `Monthly figures and the 10%-of-income test cover the student's own loans (federal student loans plus any private loans), compared with the graduate's gross income. Parent PLUS is borrowed and repaid by the parent, so its standard payment is shown separately and not counted against the graduate's income. Graduates are assumed to be employed full time every year; unemployment, graduate school, taxes and inflation are not modeled.`,
    `Scorecard earnings cover graduates who received federal financial aid and were working and not enrolled in the year measured (4-year figure in 2024 dollars), so they leave out graduates with no earnings and graduates who paid without federal aid. Taxes and inflation after 2024 are not modeled.`,
  ];

  return {
    debt: bal.balance, debtDetail: { principal: bal.principal, accruedInterest: bal.accruedInterest, feesTotal: bal.feesTotal, netProceeds: bal.netProceeds, byType: bal.byType, weightedAprPct: bal.weightedAprPct },
    plan: plan === 'rap' ? 'rap' : 'standard',
    medianMonthly: top.medianMonthly, p90Monthly: top.p90Monthly, shareOver10pctIncome: top.shareOver10pctIncome, parentPlusMonthly,
    histogram: hist, histogramUnit: 'percent of gross income (first-year monthly payment on the student loans only x 12 / year-1 income x 100); x = lower edge of bin; last bin also holds values above the 99th percentile',
    histogramDollars: histDollars,
    plans, income: { year1Median: Math.round(y1), year4Median: Math.round(medPath[3]), sigma },
    nSims, seed, assumptions,
  };
}

function histogram(values, bins) {
  if (!values.length) return [];
  const s = sortNum2(values);
  const lo = s[0], hi = Math.max(percentile(s, 0.99), lo + 1);
  if (hi - lo < 1e-9 || s[s.length - 1] - s[0] < 1e-9) return [{ x: r2(lo), n: values.length }];
  const w = (hi - lo) / bins;
  const out = Array.from({ length: bins }, (_, i) => ({ x: r2(lo + i * w), n: 0 }));
  for (const v of values) out[Math.min(bins - 1, Math.floor((v - lo) / w))].n++; // last bin also holds values above the 99th percentile
  return out;
}
const sortNum2 = (a) => a.slice().sort((x, y) => x - y);
