import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLetterText } from '../engine/parse.js';

const read = (p) => readFileSync(new URL('../samples/' + p, import.meta.url), 'utf8');

for (const id of ['a', 'b', 'c']) {
  test(`parse letter-${id}`, () => {
    const text = read(`letter-${id}.txt`);
    const expected = JSON.parse(read(`letter-${id}.expected.json`));
    const got = parseLetterText(text);

    assert.equal(got.school, expected.school, 'school name');

    // Every expected cost is found with the right annual amount.
    for (const [k, v] of Object.entries(expected.costs)) {
      assert.equal(got.costs[k], v, `cost ${k}`);
    }
    // No invented costs.
    for (const k of Object.keys(got.costs)) {
      assert.ok(k in expected.costs, `unexpected cost key ${k}`);
    }

    // Items match by label, amount and period; totals and balances are not items.
    assert.equal(got.items.length, expected.items.length, 'item count');
    for (const e of expected.items) {
      const hit = got.items.find((i) => i.label === e.label);
      assert.ok(hit, `missing item ${e.label}`);
      assert.equal(hit.amount, e.amount, `${e.label} amount`);
      assert.equal(hit.period, e.period, `${e.label} period`);
    }
    assert.ok(got.confidence > 0.5 && got.confidence <= 0.9, `confidence ${got.confidence}`);
  });
}

test('empty and junk input does not throw', () => {
  const r = parseLetterText('hello world, no money here');
  assert.deepEqual(r.items, []);
  assert.equal(r.confidence, 0);
  assert.deepEqual(parseLetterText('').costs, {});
});

test('semester cost lines are annualised', () => {
  const r = parseLetterText('ESTIMATED COSTS (per semester)\nTuition $5,000\nHousing $4,000\nAWARD\nState Grant $1,000 per year');
  assert.equal(r.costs.tuition, 10000);
  assert.equal(r.costs.housing, 8000);
  assert.equal(r.items[0].period, 'year');
});
