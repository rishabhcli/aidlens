import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { simulateOutcome, mulberry32, percentile, medianIncomePath, DEFAULT_SIGMA } from '../engine/montecarlo.js';
import { summarizeLetter } from '../engine/aid.js';
import { loadRates, loadRap, loadDispersion } from '../engine/data.js';

const summary = summarizeLetter({
  costs: { tuition: 20000, housing: 12000, food: 5000, books: 1000 },
  items: [{ label: 'Federal Direct Subsidized Loan', amount: 3500 }, { label: 'Federal Direct Unsubsidized Loan', amount: 2000 }, { label: 'Parent PLUS', amount: 5000 }],
});
const program = { cip4: '1101', title: 'Computer Science', earn1yr: 60000, earn4yr: 80000 };

test('mulberry32 is deterministic and in [0,1)', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 100; i++) { const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1); }
});

test('same seed gives identical output, different seed differs', async () => {
  const rates = await loadRates(), rap = await loadRap();
  const a = simulateOutcome({ summary, program, rates, rap, seed: 7, nSims: 2000 });
  const b = simulateOutcome({ summary, program, rates, rap, seed: 7, nSims: 2000 });
  const c = simulateOutcome({ summary, program, rates, rap, seed: 8, nSims: 2000 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.plans.rap.p90Monthly, c.plans.rap.p90Monthly);
});

test('output shape and sanity', async () => {
  const rates = await loadRates(), rap = await loadRap();
  const o = simulateOutcome({ summary, years: 4, program, rates, rap, seed: 1 });
  assert.equal(o.nSims, 5000);
  assert.ok(o.debt > 4 * (3500 + 2000 + 5000));
  assert.ok(o.medianMonthly > 0);
  assert.ok(o.p90Monthly >= o.medianMonthly);
  assert.ok(o.shareOver10pctIncome >= 0 && o.shareOver10pctIncome <= 1);
  assert.equal(o.histogram.reduce((s, h) => s + h.n, 0), 5000);
  assert.ok(o.histogram.every((h) => 'x' in h && 'n' in h));
  assert.ok(Array.isArray(o.assumptions) && o.assumptions.length >= 5);
  assert.ok(o.assumptions.some((t) => /grow/i.test(t)) && o.assumptions.some((t) => /sigma/i.test(t)));
  assert.ok(o.plans.rap.p90Monthly >= o.plans.rap.medianMonthly);
  assert.equal(o.plans.standard.p90Monthly, o.plans.standard.medianMonthly); // fixed payment
});

test('higher earnings lower the payment burden under the standard plan', async () => {
  const rates = await loadRates(), rap = await loadRap();
  const poor = simulateOutcome({ summary, program: { earn1yr: 30000, earn4yr: 36000 }, rates, rap, seed: 3, nSims: 2000 });
  const rich = simulateOutcome({ summary, program: { earn1yr: 90000, earn4yr: 120000 }, rates, rap, seed: 3, nSims: 2000 });
  assert.ok(poor.shareOver10pctIncome > rich.shareOver10pctIncome);
  assert.ok(poor.plans.standard.medianBurdenPct > rich.plans.standard.medianBurdenPct);
});

test('median income path hits the Scorecard points', () => {
  const { path, y1 } = medianIncomePath(program);
  assert.equal(Math.round(path[0]), 60000);
  assert.equal(Math.round(path[3]), 80000);
  assert.equal(y1, 60000);
  assert.ok(path[10] > path[3]);
  assert.throws(() => medianIncomePath({ earn1yr: null, earn4yr: null }));
});

test('simulated incomes center on the program median', () => {
  // sigma comes from the data file; the multiplier exp(sigma*z) has median 1
  const rand = mulberry32(5);
  const xs = [];
  for (let i = 0; i < 4001; i++) { let u = 0; while (u === 0) u = rand(); const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); xs.push(Math.exp(DEFAULT_SIGMA * z)); }
  xs.sort((a, b) => a - b);
  assert.ok(Math.abs(percentile(xs, 0.5) - 1) < 0.06);
});

test('no loans means no debt and no payments', () => {
  const o = simulateOutcome({ summary: { loans: { sub: 0, unsub: 0, parentPlus: 0, private: 0 } }, program, nSims: 500 });
  assert.equal(o.debt, 0);
  assert.equal(o.medianMonthly, 0);
  assert.equal(o.shareOver10pctIncome, 0);
});

test('DEFAULT_SIGMA matches data/earnings_dispersion.json', async () => {
  const d = await loadDispersion();
  assert.ok(Math.abs(d.sigmaP6 - DEFAULT_SIGMA) < 0.0005);
  assert.ok(d.source && d.retrieved);
});
