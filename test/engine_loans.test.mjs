import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyPayment, balanceAtRepayment, standardPlan, standardTermYears, rapMonthly, simulateRepayment, FALLBACK_RATES, FALLBACK_RAP, resolveRates, resolveRap } from '../engine/loans.js';
import { loadRates, loadRap } from '../engine/data.js';

const close = (a, b, eps = 0.005) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test('monthlyPayment: $27,000 at 6.39% over 10 years matches the closed form and the amortization schedule', () => {
  const r = 0.0639 / 12, n = 120;
  const expected = 27000 * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1); // standard formula, different algebraic form
  close(monthlyPayment(27000, 6.39, 10), expected, 1e-9);
  close(monthlyPayment(27000, 6.39, 10), 305.07, 0.005);
  let bal = 27000; const pay = monthlyPayment(27000, 6.39, 10);
  for (let i = 0; i < n; i++) bal = bal * (1 + r) - pay;
  close(bal, 0, 1e-6);
});

test('monthlyPayment: zero rate and empty balance', () => {
  close(monthlyPayment(12000, 0, 10), 100, 1e-9);
  assert.equal(monthlyPayment(0, 6, 10), 0);
});

test('rapMonthly follows the published bands, dependents and the $10 floor', () => {
  assert.equal(rapMonthly(8000, 0), 10);
  assert.equal(rapMonthly(10000, 0), 10);
  assert.equal(rapMonthly(10001, 0), 10); // 1% of 10,001 / 12 = 8.33, floored to $10
  assert.equal(rapMonthly(15000, 0), 12.5);
  assert.equal(rapMonthly(20000, 0), 16.67); // 20,000 is still the 1% band
  assert.equal(rapMonthly(30000, 0), 50);
  assert.equal(rapMonthly(30001, 0), 75); // 3% band applies to the whole AGI
  assert.equal(rapMonthly(45000, 0), 150);
  assert.equal(rapMonthly(45000, 2), 50);
  assert.equal(rapMonthly(30000, 1), 10);
  assert.equal(rapMonthly(75000, 1), 387.5);
  assert.equal(rapMonthly(120000, 0), 1000);
  assert.equal(rapMonthly(-500, 0), 10);
});

test('Tiered Standard term tiers', () => {
  assert.equal(standardTermYears(24999.99), 10);
  assert.equal(standardTermYears(25000), 15);
  assert.equal(standardTermYears(49999), 15);
  assert.equal(standardTermYears(50000), 20);
  assert.equal(standardTermYears(100000), 25);
  const p = standardPlan(30000, 6.52);
  assert.equal(p.years, 15);
  close(p.monthly, monthlyPayment(30000, 6.52, 15), 0.005);
  const small = standardPlan(3000, 6.52);
  assert.equal(small.monthly, 50); // $50 minimum
  assert.ok(small.minApplied);
  // term follows principal, not the interest-inflated balance
  assert.equal(standardPlan(26000, 6.52, { principal: 24000 }).years, 10);
});

test('balanceAtRepayment: subsidized has no interest, unsubsidized and PLUS accrue, fees reported separately', async () => {
  const rates = await loadRates();
  const b = balanceAtRepayment({ annualLoans: { sub: 3500, unsub: 2000, parentPlus: 8000, private: 0 }, years: 4, rates });
  assert.equal(b.byType.sub, 14000);
  // unsub: 2000 x 6.52% x (4+3+2+1 years + 4 x 6 months of grace)
  close(b.byType.unsub, 8000 + 2000 * 0.0652 * (10 + 2), 0.01);
  // PLUS: 8000 x 9.07% x (4+3+2+1) years, no grace
  close(b.byType.parentPlus, 32000 + 8000 * 0.0907 * 10, 0.01);
  close(b.balance, b.principal + b.accruedInterest, 0.01);
  close(b.feesTotal, 4 * 5500 * 0.01057 + 4 * 8000 * 0.04228, 0.01); // 1.057% on sub/unsub, 4.228% on PLUS
  close(b.netProceeds, b.principal - b.feesTotal, 0.01);
  assert.ok(b.weightedAprPct > 6.52 && b.weightedAprPct < 9.07);
});

test('balanceAtRepayment: nothing borrowed', () => {
  const b = balanceAtRepayment({ annualLoans: {}, years: 4 });
  assert.equal(b.balance, 0);
  assert.equal(b.weightedAprPct, 0);
});

test('built-in fallbacks match data/rates.json and data/rap.json', async () => {
  const rates = resolveRates(await loadRates());
  for (const t of ['sub', 'unsub', 'parentPlus']) assert.deepEqual(rates[t], FALLBACK_RATES[t], t);
  assert.equal(rates.private.aprPct, FALLBACK_RATES.private.aprPct);
  const rap = resolveRap(await loadRap());
  assert.deepEqual(rap, FALLBACK_RAP);
});

test('simulateRepayment standard: fixed payment retires the loan in the tier term', () => {
  const s = simulateRepayment({ balance: 30000, aprPct: 6.52, plan: 'standard' });
  assert.equal(s.payoffYears, 15);
  assert.equal(s.forgiven, 0);
  close(s.totalPaid, 30000 + s.totalInterest, 0.01);
  close(s.totalPaid, monthlyPayment(30000, 6.52, 15) * 180, 0.5);
});

test('simulateRepayment RAP: payment tracks prior-year income, interest waived, forgiveness at 30 years', () => {
  const a = simulateRepayment({ balance: 30000, aprPct: 6.52, incomePath: [60000, 63000, 66000], plan: 'rap' });
  assert.deepEqual(a.monthlyByYear.slice(0, 3), [250, 250, 315]); // year 1 uses incomePath[0], later years use the prior year
  assert.equal(a.forgiven, 0);
  const low = simulateRepayment({ balance: 60000, aprPct: 6.52, incomePath: [20000], plan: 'rap' });
  assert.equal(low.payoffYears, 30);
  assert.ok(low.forgiven > 0 && low.forgiven < 60000);
  assert.ok(low.interestWaived > 0);
  close(low.principalMatch, low.totalPaid, 0.05); // payment below $50 and below interest: match equals the payment
  close(low.forgiven, 60000 - low.totalPaid, 0.05);
});

test('simulateRepayment rejects unknown plans and handles empty balances', () => {
  assert.throws(() => simulateRepayment({ balance: 1000, aprPct: 5, plan: 'bogus' }));
  assert.equal(simulateRepayment({ balance: 0, aprPct: 5, plan: 'rap' }).totalPaid, 0);
});
