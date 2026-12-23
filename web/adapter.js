// Glue between the UI and engine/*. Keeps every engine call in one place so the
// UI only sees one result object. Imports are dynamic so the page still loads if
// a module fails.
export async function loadEngine() {
  const eng = {};
  const errors = [];
  const tryImport = async (path, names) => {
    try {
      const m = await import(path);
      for (const n of names) if (typeof m[n] === 'function') eng[n] = m[n];
      return m;
    } catch (e) {
      errors.push(`${path.split('/').pop()}: ${e.message}`);
      return null;
    }
  };
  await tryImport('../engine/aid.js', ['classifyItem', 'summarizeLetter']);
  await tryImport('../engine/loans.js', ['monthlyPayment', 'balanceAtRepayment', 'standardPlan', 'rapMonthly', 'simulateRepayment']);
  await tryImport('../engine/montecarlo.js', ['simulateOutcome']);
  await tryImport('../engine/data.js', ['loadRates', 'loadRap', 'searchSchools', 'getPrograms']);
  eng.analyze = (letter, program) => analyze(eng, letter, program);
  return { eng, error: errors.length ? errors.join('; ') : '' };
}

const SEED = 20261222;
const N_SIMS = 5000;

async function analyze(eng, letter, program) {
  const summary = eng.summarizeLetter(letter);
  const [rates, rap] = await Promise.all([eng.loadRates(), eng.loadRap()]);
  const sim = eng.simulateOutcome({ summary, years: 4, program, nSims: N_SIMS, seed: SEED, plan: 'rap', rates, rap });
  const simStd = eng.simulateOutcome({ summary, years: 4, program, nSims: N_SIMS, seed: SEED, plan: 'standard', rates, rap });
  const d = sim.debtDetail || {};
  const by = d.byType || {};
  const allAid = (summary.giftAid || 0) + (summary.workStudy || 0) + (summary.loanTotal || 0);
  const letterImplied = Math.max(0, (summary.coa || 0) - allAid);
  const student = (by.sub || 0) + (by.unsub || 0);
  const parts = [];
  if (student > 0) parts.push(`${fmt(student)} federal student loans`);
  if (by.parentPlus > 0) parts.push(`${fmt(by.parentPlus)} Parent PLUS`);
  if (by.private > 0) parts.push(`${fmt(by.private)} private`);
  const medianIncome = Number.isFinite(program.earn4yr) ? program.earn4yr : program.earn1yr;
  return {
    summary, sim, nSims: sim.nSims, seed: sim.seed, allAid, letterImplied,
    loansTotal: summary.loanTotal || 0,
    balance: sim.debt,
    borrowed: d.principal, interestAdded: d.accruedInterest, feesTotal: d.feesTotal,
    loanBreakdown: parts.join(' + ') || 'no loans on this letter',
    aprNote: `${d.weightedAprPct ?? 0}% weighted APR`,
    std: sim.plans.standard, rapPlan: sim.plans.rap,
    stdMonthly: sim.plans.standard.medianMonthly,
    parentPlusMonthly: sim.plans.standard.parentPlusMonthly || 0,
    rapMonthly: sim.plans.rap.medianMonthly,
    shareStd: sim.plans.standard.shareOver10pctIncome,
    shareRap: sim.plans.rap.shareOver10pctIncome,
    income: sim.income,
    histograms: { rap: sim.histogram, standard: simStd.histogram },
    thresholdMonthly: Number.isFinite(medianIncome) ? (medianIncome * 0.1) / 12 : null,
  };
}

const fmt = (n) => '$' + Math.round(n).toLocaleString('en-US');
