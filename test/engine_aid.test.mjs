import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyItem, summarizeLetter, annualize, LIMITS } from '../engine/aid.js';
import { loadRates } from '../engine/data.js';

const cases = [
  ['Federal Direct Subsidized Loan', 'loan_sub', false],
  ['Federal Direct Unsubsidized Loan', 'loan_unsub', false],
  ['Direct Sub Loan', 'loan_sub', false],
  ['Direct Unsub Loan', 'loan_unsub', false],
  ['Parent PLUS Loan', 'loan_parent_plus', false],
  ['Federal Direct Parent PLUS', 'loan_parent_plus', false],
  ['Federal Work-Study', 'work_study', false],
  ['FWS Student Employment', 'work_study', false],
  ['Federal Pell Grant', 'grant', true],
  ['Cal Grant A', 'grant', true],
  ['University Grant', 'grant', true],
  ['Presidential Scholarship', 'scholarship', true],
  ["Dean's Merit Scholarship", 'scholarship', true],
  ['Private Education Loan (Sallie Mae)', 'loan_private', false],
  ['Alternative Student Loan', 'loan_private', false],
  ['Housing Deposit Credit', 'unknown', false],
];
for (const [label, kind, free] of cases) {
  test(`classifyItem: "${label}" -> ${kind}`, () => {
    const r = classifyItem({ label, amount: 5000, period: 'year' });
    assert.equal(r.kind, kind);
    assert.equal(r.free, free);
    assert.ok(r.confidence >= 0 && r.confidence <= 1);
  });
}

test('classifyItem: keyword matches are confident, guesses are not', () => {
  assert.ok(classifyItem({ label: 'Federal Direct Subsidized Loan', amount: 3500 }).confidence >= 0.9);
  assert.ok(classifyItem({ label: 'Housing Deposit Credit', amount: 500 }).confidence < 0.5);
  const generic = classifyItem({ label: 'Federal Direct Loan', amount: 2000 });
  assert.equal(generic.kind, 'loan_unsub'); // conservative default for an untyped federal loan
  assert.ok(generic.confidence < 0.7);
  assert.equal(classifyItem({ label: 'Federal Direct Loan', amount: 3500 }).kind, 'loan_sub');
});

test('classifyItem: amounts above federal limits lower confidence', () => {
  const r = classifyItem({ label: 'Federal Direct Unsubsidized Loan', amount: 30000 });
  assert.equal(r.kind, 'loan_unsub');
  assert.ok(r.confidence <= 0.35);
  const big = classifyItem({ label: 'Federal Direct Loan', amount: 18000 });
  assert.equal(big.kind, 'unknown');
});

test('annualize: periods', () => {
  assert.equal(annualize(2750, 'semester'), 5500);
  assert.equal(annualize(1000, 'quarter'), 3000);
  assert.equal(annualize(40000, 'total4yr'), 10000);
  assert.equal(annualize('$1,200', 'year'), 1200);
  assert.equal(classifyItem({ label: 'Pell Grant', amount: 3500, period: 'semester' }).annual, 7000);
});

test('summarizeLetter: totals and definitions', () => {
  const s = summarizeLetter({
    school: 'Test U',
    costs: { tuition: 30000, fees: 1000, housing: 12000, food: 6000, books: 1000, transport: 500, personal: 1500 },
    items: [
      { label: 'Merit Scholarship', amount: 15000 },
      { label: 'Federal Pell Grant', amount: 3500 },
      { label: 'Federal Direct Subsidized Loan', amount: 3500 },
      { label: 'Federal Direct Unsubsidized Loan', amount: 2000 },
      { label: 'Federal Work-Study', amount: 2500 },
    ],
  });
  assert.equal(s.coa, 52000);
  assert.equal(s.directCost, 49000);
  assert.equal(s.giftAid, 18500);
  assert.equal(s.workStudy, 2500);
  assert.deepEqual(s.loans, { sub: 3500, unsub: 2000, parentPlus: 0, private: 0 });
  assert.equal(s.netPrice, 33500);
  assert.equal(s.cashGap, 28000); // 52000 - 18500 - 5500, work-study excluded
  assert.deepEqual(s.warnings.map((w) => w.code), ['WORK_STUDY_NOT_GUARANTEED']);
});

test('summarizeLetter: warning codes', () => {
  const s = summarizeLetter({
    costs: { tuition: 40000, housing: 14000 },
    items: [
      { label: 'Parent PLUS Loan', amount: 20000 },
      { label: 'Federal Direct Subsidized Loan Award', amount: 3500 },
      { label: 'Federal Work-Study', amount: 2000 },
      { label: 'Mystery credit', amount: 300 },
    ],
  });
  const codes = s.warnings.map((w) => w.code);
  for (const c of ['PLUS_COUNTED_AS_AID', 'MISSING_INDIRECT_COSTS', 'LOAN_LABELED_AS_AWARD', 'WORK_STUDY_NOT_GUARANTEED', 'UNKNOWN_ITEM']) assert.ok(codes.includes(c), c);
  assert.ok(s.warnings.every((w) => typeof w.message === 'string' && w.message.length > 10));
  assert.equal(s.loans.parentPlus, 20000);
});

test('summarizeLetter: aid above cost shows a refund, not a negative gap', () => {
  const s = summarizeLetter({ costs: { tuition: 10000, books: 500 }, items: [{ label: 'Full Tuition Scholarship', amount: 12000 }] });
  assert.equal(s.cashGap, 0);
  assert.equal(s.refund, 1500);
});

test('LIMITS mirror data/rates.json loanLimits', async () => {
  const L = (await loadRates()).loanLimits;
  assert.equal(LIMITS.depUndergradAnnualTotalMax, L.dependentUndergrad.annualTotal.year3plus);
  assert.equal(LIMITS.indepUndergradAnnualTotalMax, L.independentUndergrad.annualTotal.year3plus);
  assert.deepEqual(LIMITS.subsidizedAnnualMax, [L.dependentUndergrad.annualMaxSubsidized.year1, L.dependentUndergrad.annualMaxSubsidized.year2, L.dependentUndergrad.annualMaxSubsidized.year3plus]);
  assert.equal(LIMITS.parentPlusAnnualMax, L.parentPlus.annualPerDependentStudent);
});
