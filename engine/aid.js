// Award-letter classification and cost/aid summary. Pure functions, keyword plus amount based.
// Dollar limits used below come from data/rates.json loanLimits (studentaid.gov, 2026-27) and are mirrored here
// so the module stays synchronous; a test checks they match the data file.

export const LIMITS = {
  depUndergradAnnualTotalMax: 7500, // dependent undergraduate, third year and beyond
  indepUndergradAnnualTotalMax: 12500, // independent undergraduate, third year and beyond
  subsidizedAnnualMax: [3500, 4500, 5500], // year 1, 2, 3+
  parentPlusAnnualMax: 20000,
};

const KINDS = ['grant', 'scholarship', 'work_study', 'loan_sub', 'loan_unsub', 'loan_parent_plus', 'loan_private', 'unknown'];
export const LOAN_KINDS = ['loan_sub', 'loan_unsub', 'loan_parent_plus', 'loan_private'];
const PERIOD_DIVISOR = { year: 1, semester: 2, quarter: 3, total4yr: 4 };

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (v == null) return 0;
  const s = String(v).replace(/[,$\s]/g, '');
  const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
  const n = parseFloat(s.replace(/[()\-]/g, ''));
  return Number.isFinite(n) ? (neg ? -n : n) : 0;
}

/** Annual dollars from an amount and its period. semester x2, quarter x3, total4yr / 4. */
export function annualize(amount, period = 'year') {
  const a = toNumber(amount);
  switch (period) {
    case 'semester': return a * 2;
    case 'quarter': return a * 3;
    case 'total4yr': return a / 4;
    default: return a;
  }
}

const RX = {
  parentPlus: /parent[\s-]*plus|plus\s+loan|direct\s+plus|parent\s+(?:direct\s+)?loan|loan\s+for\s+parents|parents?\W+loan/,
  gradPlus: /grad(?:uate)?[\s-]*plus/,
  privateLoan: /private|alternative\s+(?:student\s+)?loan|bank\s+loan|credit[\s-]*union|sallie|navient|sofi\b|earnest|college\s*ave|nelnet\s+bank|citizens\s+bank|discover\s+(?:student|loan)|institutional\s+loan|school\s+loan|payment\s+plan\s+loan|signature\s+loan|extended\s+loan/,
  unsub: /unsub|un-sub|non[\s-]*subsidized/,
  sub: /subsidi[sz]ed|\bsubs?\b/,
  federalLoan: /direct\s+loan|stafford|federal\s+(?:direct\s+)?(?:student\s+)?loan|fed\s+direct|dl\s+(?:sub|unsub)|\bfdl\b|perkins/,
  workStudy: /work[\s-]*study|\bfws\b|\bcws\b|student\s+(?:employment|job)|campus\s+(?:job|employment)|\bjob\b/,
  grant: /pell|\bseog\b|supplemental\s+educational\s+opportunity|\bgrant\b|\bgrants\b|cal\s*grant|\bmap\b\s*grant|bright\s+futures|state\s+(?:aid|award)|need[\s-]*based\s+(?:aid|award)|tuition\s+assistance|\bfsag\b|\bteach\b/,
  scholarship: /scholar|merit|waiver|fellowship|\bhonou?rs?\b|presidential|trustee|dean'?s|athletic|tuition\s+(?:remission|exchange)|full[\s-]*ride|\baward\b|\bgift\b|endowed|sponsored|discount/,
  loanWord: /\bloan\b|\bloans\b|borrow/,
};

/**
 * classifyItem({label, amount, period}) -> {label, amount, annual, kind, free, confidence, reason}
 * kind: grant | scholarship | work_study | loan_sub | loan_unsub | loan_parent_plus | loan_private | unknown
 * free: true for money that never has to be repaid or earned (grant, scholarship).
 */
export function classifyItem({ label = '', amount = 0, period = 'year' } = {}) {
  const raw = String(label);
  const l = raw.toLowerCase().replace(/[_/]+/g, ' ').replace(/\s+/g, ' ').trim();
  const annual = annualize(amount, period);
  let kind = 'unknown', confidence = 0.2, reason = 'no keyword matched';
  const set = (k, c, why) => { kind = k; confidence = c; reason = why; };

  const hasLoan = RX.loanWord.test(l);
  if (RX.gradPlus.test(l)) set('unknown', 0.35, 'Grad PLUS is a graduate loan; not modeled for undergraduate letters');
  else if (RX.parentPlus.test(l) && (hasLoan || /plus/.test(l))) set('loan_parent_plus', /parent/.test(l) ? 0.97 : 0.8, 'keyword: Parent PLUS / PLUS loan');
  else if (RX.privateLoan.test(l) && (hasLoan || /private|alternative/.test(l))) set('loan_private', /private|alternative/.test(l) ? 0.93 : 0.7, 'keyword: private, alternative or institutional loan');
  else if (RX.unsub.test(l)) set('loan_unsub', 0.97, 'keyword: unsubsidized');
  else if (RX.sub.test(l)) set('loan_sub', 0.97, 'keyword: subsidized');
  else if (RX.federalLoan.test(l) || (hasLoan && /federal|direct|stafford/.test(l))) {
    // generic federal loan: use the amount to guess the type
    if (/perkins/.test(l)) set('loan_sub', 0.4, 'Perkins loan (program ended); treated like subsidized, check the letter');
    else if (annual === LIMITS.subsidizedAnnualMax[0] || annual === LIMITS.subsidizedAnnualMax[1]) set('loan_sub', 0.45, 'generic federal loan; amount equals the first- or second-year subsidized maximum, confirm the type');
    else if (annual > LIMITS.indepUndergradAnnualTotalMax) set('unknown', 0.3, 'generic federal loan above the annual undergraduate limit; may be Parent PLUS or private');
    else set('loan_unsub', 0.55, 'generic federal loan; assumed unsubsidized (interest accrues)');
  } else if (hasLoan && RX.grant.test(l) && !/loan\s+(?:forgiveness)/.test(l)) set('unknown', 0.3, 'label mixes grant and loan words');
  else if (hasLoan) set('unknown', 0.3, 'loan with no lender or type keyword');
  else if (RX.workStudy.test(l)) set('work_study', /work[\s-]*study|\bfws\b/.test(l) ? 0.95 : 0.65, 'keyword: work-study / student employment');
  else if (RX.grant.test(l)) set('grant', /pell|seog|cal\s*grant/.test(l) ? 0.97 : 0.9, 'keyword: grant');
  else if (RX.scholarship.test(l)) set('scholarship', /scholar|fellowship|waiver/.test(l) ? 0.92 : 0.65, 'keyword: scholarship / merit / award');

  // Amount sanity checks lower confidence rather than change the kind.
  if (kind === 'loan_unsub' || kind === 'loan_sub') {
    if (annual > LIMITS.indepUndergradAnnualTotalMax) { confidence = Math.min(confidence, 0.35); reason += '; amount is above the federal annual undergraduate limit'; }
    else if (kind === 'loan_sub' && annual > LIMITS.subsidizedAnnualMax[2]) { confidence = Math.min(confidence, 0.45); reason += '; amount is above the subsidized annual maximum'; }
  }
  if (kind === 'loan_parent_plus' && annual > LIMITS.parentPlusAnnualMax) { confidence = Math.min(confidence, 0.6); reason += '; amount is above the $20,000 annual Parent PLUS limit'; }
  if (annual <= 0 && kind !== 'unknown') { confidence = Math.min(confidence, 0.5); reason += '; no positive amount'; }

  return { label: raw, amount: toNumber(amount), annual: Math.round(annual * 100) / 100, kind, free: kind === 'grant' || kind === 'scholarship', confidence: Math.round(confidence * 100) / 100, reason };
}

const $ = (n) => '$' + Math.round(n).toLocaleString('en-US');
const COST_KEYS = ['tuition', 'fees', 'housing', 'food', 'books', 'transport', 'personal', 'other'];

/**
 * summarizeLetter({school, costs, items}) -> {coa, directCost, giftAid, workStudy, loans, netPrice, cashGap, warnings, ...}
 * All figures are annual dollars. Definitions:
 *   coa        = sum of listed cost lines.
 *   directCost = tuition + fees + housing + food (amounts the school typically bills; assumes housing and food are on-campus).
 *   giftAid    = grants + scholarships (money that is not repaid).
 *   netPrice   = coa - giftAid (the usual definition: cost after gift aid, before loans and work).
 *   cashGap    = coa - giftAid - all loans, floored at 0 (what the family still has to find after borrowing at the offered level;
 *                work-study is excluded because it is earned through a job and not guaranteed). refund = amount by which aid exceeds cost.
 */
export function summarizeLetter({ school = '', costs = {}, items = [] } = {}) {
  const c = {};
  for (const k of COST_KEYS) c[k] = Math.max(0, toNumber(costs?.[k]));
  const coa = COST_KEYS.reduce((s, k) => s + c[k], 0);
  const directCost = c.tuition + c.fees + c.housing + c.food;
  const classified = (items || []).map((it) => ({ ...classifyItem(it), source: it }));
  const sum = (kinds) => classified.filter((x) => kinds.includes(x.kind)).reduce((s, x) => s + x.annual, 0);
  const giftAid = sum(['grant', 'scholarship']);
  const workStudy = sum(['work_study']);
  const loans = { sub: sum(['loan_sub']), unsub: sum(['loan_unsub']), parentPlus: sum(['loan_parent_plus']), private: sum(['loan_private']) };
  const loanTotal = loans.sub + loans.unsub + loans.parentPlus + loans.private;
  const unknownTotal = sum(['unknown']);
  const netPrice = coa - giftAid;
  const gapRaw = coa - giftAid - loanTotal;
  const cashGap = Math.max(0, gapRaw);

  const warnings = [];
  if (loans.parentPlus > 0) warnings.push({ code: 'PLUS_COUNTED_AS_AID', message: `Parent PLUS (${$(loans.parentPlus)} a year) is a loan your parents borrow and repay with interest. Do not count it as financial aid when comparing offers.` });
  if (coa > 0 && c.books + c.transport + c.personal + c.other === 0) warnings.push({ code: 'MISSING_INDIRECT_COSTS', message: 'The cost of attendance has no books, transportation or personal expenses. Real yearly spending is usually higher than this letter shows.' });
  else if (coa === 0) warnings.push({ code: 'MISSING_INDIRECT_COSTS', message: 'No cost of attendance was found, so net price and cash gap cannot be trusted. Enter tuition, housing and the other cost lines.' });
  const awardLoans = classified.filter((x) => LOAN_KINDS.includes(x.kind) && /\b(award|awards|grant|scholarship|gift|free|aid)\b/i.test(x.label));
  for (const x of awardLoans) warnings.push({ code: 'LOAN_LABELED_AS_AWARD', message: `"${x.label}" (${$(x.annual)} a year) is labeled like an award but is a loan that has to be repaid.` });
  if (workStudy > 0) warnings.push({ code: 'WORK_STUDY_NOT_GUARANTEED', message: `Work-study (${$(workStudy)} a year) is only an eligibility to earn wages from a campus job. It is not credited to the bill and is not guaranteed.` });
  const unsure = classified.filter((x) => x.kind === 'unknown' || x.confidence < 0.5);
  for (const x of unsure) warnings.push({ code: 'UNKNOWN_ITEM', message: `Could not tell what "${x.label}" (${$(x.annual)} a year) is${x.kind === 'unknown' ? '' : ` (best guess: ${x.kind.replace(/_/g, ' ')})`}. Check the letter and fix its type.` });

  const r = (x) => Math.round(x * 100) / 100;
  return {
    school, coa: r(coa), directCost: r(directCost), giftAid: r(giftAid), workStudy: r(workStudy),
    loans: { sub: r(loans.sub), unsub: r(loans.unsub), parentPlus: r(loans.parentPlus), private: r(loans.private) },
    netPrice: r(netPrice), cashGap: r(cashGap), refund: r(Math.max(0, -gapRaw)),
    loanTotal: r(loanTotal), unknownTotal: r(unknownTotal), costs: c, items: classified.map(({ source, ...x }) => x), warnings,
  };
}

export { KINDS };
