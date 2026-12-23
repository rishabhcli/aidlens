// Loan math. Pure functions, no I/O. Parameters come from data/rates.json and data/rap.json
// (pass the loaded objects in). Built-in fallbacks below mirror those files; a test keeps them in sync.

export const FALLBACK_RATES = {
  sub: { aprPct: 6.52, feePct: 1.057, graceMonths: 6, accruesInSchool: false },
  unsub: { aprPct: 6.52, feePct: 1.057, graceMonths: 6, accruesInSchool: true },
  parentPlus: { aprPct: 9.07, feePct: 4.228, graceMonths: 0, accruesInSchool: true },
  private: { aprPct: 9.0, feePct: 0, graceMonths: 0, accruesInSchool: true }, // placeholder, unverified (data/rates.json private.verified === false)
};
export const FALLBACK_RAP = {
  flatAtOrBelow: { agi: 10000, annual: 120 },
  bands: [[10000, 20000, 1], [20000, 30000, 2], [30000, 40000, 3], [40000, 50000, 4], [50000, 60000, 5], [60000, 70000, 6], [70000, 80000, 7], [80000, 90000, 8], [90000, 100000, 9], [100000, Infinity, 10]],
  dependentReduction: 50, minMonthly: 10, maxMonths: 360, principalMatchCap: 50,
  tiers: [[0, 25000, 10], [25000, 50000, 15], [50000, 100000, 20], [100000, Infinity, 25]], standardMin: 50,
};

/** Normalize the loaded rates.json (or nothing) into {sub, unsub, parentPlus, private}. */
export function resolveRates(rates) {
  if (!rates) return FALLBACK_RATES;
  if (rates.sub && rates.unsub) return rates; // already normalized
  const i = rates.interest, f = rates.originationFeePct, g = rates.interestWhileInSchool?.graceMonths;
  if (!i || !f) throw new Error('AidLens: unrecognized rates object');
  return {
    sub: { aprPct: i.undergradSubsidized.aprPct, feePct: f.subsidized.value, graceMonths: g?.subsidized ?? 6, accruesInSchool: false },
    unsub: { aprPct: i.undergradUnsubsidized.aprPct, feePct: f.unsubsidized.value, graceMonths: g?.unsubsidized ?? 6, accruesInSchool: true },
    parentPlus: { aprPct: i.parentPlus.aprPct, feePct: f.parentPlus.value, graceMonths: g?.parentPlus ?? 0, accruesInSchool: true },
    private: { aprPct: rates.private?.defaultAprPct ?? FALLBACK_RATES.private.aprPct, feePct: 0, graceMonths: 0, accruesInSchool: true },
  };
}

/** Normalize the loaded rap.json (or nothing) into the compact shape used below. */
export function resolveRap(rap) {
  if (!rap) return FALLBACK_RAP;
  if (rap.bands && rap.tiers) return rap; // already normalized
  const r = rap.rap, t = rap.standardNewLoans;
  if (!r || !t) throw new Error('AidLens: unrecognized rap object');
  return {
    flatAtOrBelow: { agi: r.baseBands.flatAnnualAtOrBelow.agi, annual: r.baseBands.flatAnnualAtOrBelow.annualPayment },
    bands: r.baseBands.bands.map((b) => [b.agiOver, b.agiUpTo ?? Infinity, b.pctOfAgi]),
    dependentReduction: r.dependentReductionMonthly.value, minMonthly: r.minMonthly.value,
    maxMonths: r.maxRepaymentYears.value * 12, principalMatchCap: r.principalMatch.capMonthly,
    tiers: t.tiers.map((x) => [x.balanceAtLeast, x.balanceUnder ?? Infinity, x.years]), standardMin: t.minMonthly,
  };
}

const round2 = (x) => Math.round(x * 100) / 100;

/** Level monthly payment that retires `principal` at `aprPct` over `years`. */
export function monthlyPayment(principal, aprPct, years) {
  const n = Math.round(years * 12);
  if (!(principal > 0) || n <= 0) return 0;
  const r = aprPct / 1200;
  if (r === 0) return principal / n;
  return (principal * r) / (1 - Math.pow(1 + r, -n));
}

/**
 * Balance owed when repayment starts.
 * annualLoans: amount borrowed in each year of school, by type (the gross amount, which is what is owed).
 * Assumes each year's loan is disbursed at the start of that school year and borrowing repeats for `years` years.
 * Subsidized: no interest in school or grace. Unsubsidized, Parent PLUS and private: simple interest from disbursement
 * (plus the grace period for sub/unsub per rates), added to the balance. Origination fees are deducted from each
 * disbursement, so they do not raise the balance owed; they are reported in feesTotal and netProceeds.
 */
export function balanceAtRepayment({ annualLoans = {}, years = 4, rates } = {}) {
  const R = resolveRates(rates);
  const types = ['sub', 'unsub', 'parentPlus', 'private'];
  const byType = {}, interestByType = {};
  let principal = 0, accruedInterest = 0, feesTotal = 0, wApr = 0;
  for (const t of types) {
    const a = Math.max(0, Number(annualLoans[t]) || 0);
    const rt = R[t];
    const borrowed = a * years;
    let interest = 0;
    if (rt.accruesInSchool && a > 0) {
      // year k (0-based) is outstanding for (years - k) years, then the grace period
      for (let k = 0; k < years; k++) interest += a * (rt.aprPct / 100) * ((years - k) + rt.graceMonths / 12);
    }
    byType[t] = round2(borrowed + interest);
    interestByType[t] = round2(interest);
    principal += borrowed; accruedInterest += interest;
    feesTotal += borrowed * rt.feePct / 100;
    wApr += (borrowed + interest) * rt.aprPct;
  }
  const balance = principal + accruedInterest;
  return {
    balance: round2(balance), principal: round2(principal), accruedInterest: round2(accruedInterest),
    feesTotal: round2(feesTotal), netProceeds: round2(principal - feesTotal),
    byType, interestByType, weightedAprPct: balance > 0 ? Math.round((wApr / balance) * 1000) / 1000 : 0,
    aprByType: Object.fromEntries(types.map((t) => [t, R[t].aprPct])),
  };
}

/** Tiered Standard term in years for a total Direct Loan principal balance. */
export function standardTermYears(principalBalance, rap) {
  const P = resolveRap(rap);
  for (const [lo, hi, yrs] of P.tiers) if (principalBalance >= lo && principalBalance < hi) return yrs;
  return P.tiers[P.tiers.length - 1][2];
}

// Unrounded Tiered Standard schedule: fixed payment, at least standardMin per month (or the whole balance if smaller).
function standardSchedule(balance, aprPct, principal, rap) {
  const P = resolveRap(rap);
  const years = standardTermYears(principal ?? balance, rap);
  if (!(balance > 0)) return { years, months: 0, monthly: 0, minApplied: false };
  const level = monthlyPayment(balance, aprPct, years);
  const minApplied = level < P.standardMin;
  const monthly = minApplied ? Math.min(P.standardMin, balance * (1 + aprPct / 1200)) : level;
  let months = years * 12;
  if (minApplied) { let bal = balance, m = 0; const r = aprPct / 1200; while (bal > 0.005 && m < 1200) { bal = bal * (1 + r) - monthly; m++; } months = m; }
  return { years, months, monthly, minApplied };
}

/**
 * Tiered Standard plan (new loans after 2026-07-01). The term comes from `opts.principal` (the principal balance
 * on entering repayment, per 34 CFR 685.208) and defaults to `balance`.
 * Returns {years, months, monthly, totalPaid, totalInterest, minApplied}.
 */
export function standardPlan(balance, aprPct, opts = {}) {
  const sch = standardSchedule(balance, aprPct, opts.principal, opts.rap);
  const paid = sch.monthly * sch.months;
  return { years: sch.months / 12, months: sch.months, monthly: round2(sch.monthly), totalPaid: round2(paid), totalInterest: round2(paid - balance), minApplied: sch.minApplied };
}

/** RAP monthly payment from prior-year AGI and dependents (34 CFR 685.209). */
export function rapMonthly(agi, dependents = 0, rap) {
  const P = resolveRap(rap);
  const a = Math.max(0, Number(agi) || 0);
  let base;
  if (a <= P.flatAtOrBelow.agi) base = P.flatAtOrBelow.annual;
  else {
    const band = P.bands.find(([lo, hi]) => a > lo && a <= hi) || P.bands[P.bands.length - 1];
    base = a * band[2] / 100;
  }
  return round2(Math.max(P.minMonthly, base / 12 - P.dependentReduction * Math.max(0, dependents)));
}

/**
 * Month-by-month repayment.
 * plan 'standard': Tiered Standard fixed payment (opts.principal picks the term).
 * plan 'rap': payment recalculated each repayment year from prior-year AGI (year 1 uses incomePath[0]);
 *   unpaid interest is waived, principal falls by at least min(principalMatchCap, payment) each month,
 *   balance left after maxMonths is forgiven. Income beyond the path length repeats the last value.
 * Returns {monthlyByYear, totalPaid, payoffYears, forgiven, totalInterest, interestWaived, principalMatch}.
 */
export function simulateRepayment({ balance, aprPct, incomePath = [], plan = 'standard', dependents = 0, principal, rap } = {}) {
  const P = resolveRap(rap);
  const out = { monthlyByYear: [], totalPaid: 0, payoffYears: 0, forgiven: 0, totalInterest: 0, interestWaived: 0, principalMatch: 0 };
  if (!(balance > 0)) return out;
  const r = aprPct / 1200;
  if (plan === 'standard') {
    const sp = standardSchedule(balance, aprPct, principal, rap);
    let bal = balance, m = 0;
    while (bal > 0.005 && m < sp.months + 1) {
      const interest = bal * r; const pay = Math.min(sp.monthly, bal + interest);
      bal = bal + interest - pay; out.totalPaid += pay; out.totalInterest += interest; m++;
      if (m % 12 === 1) out.monthlyByYear.push(round2(pay));
    }
    out.payoffYears = m / 12; out.totalPaid = round2(out.totalPaid); out.totalInterest = round2(out.totalInterest);
    return out;
  }
  if (plan !== 'rap') throw new Error(`AidLens: unknown plan ${plan}`);
  let bal = balance, month = 0, pay = 0;
  while (bal > 0.005 && month < P.maxMonths) {
    if (month % 12 === 0) {
      const y = month / 12;
      const agi = incomePath.length ? incomePath[Math.min(Math.max(y - 1, 0), incomePath.length - 1)] : 0;
      pay = rapMonthly(agi, dependents, rap);
      out.monthlyByYear.push(pay);
    }
    const interest = bal * r;
    const p = Math.min(pay, bal + interest);
    const principalPaid = Math.max(0, p - interest);
    let match = 0;
    if (principalPaid < P.principalMatchCap) match = Math.min(P.principalMatchCap, p) - principalPaid;
    const waived = Math.max(0, interest - p);
    bal = Math.max(0, bal - principalPaid - match);
    // If the payment covered more than interest, interest was paid in full; otherwise the rest is waived.
    out.totalPaid += p; out.totalInterest += Math.min(interest, p); out.interestWaived += waived; out.principalMatch += match;
    month++;
  }
  out.payoffYears = month / 12;
  out.forgiven = bal > 0.005 ? round2(bal) : 0;
  out.totalPaid = round2(out.totalPaid); out.totalInterest = round2(out.totalInterest);
  out.interestWaived = round2(out.interestWaived); out.principalMatch = round2(out.principalMatch);
  return out;
}
