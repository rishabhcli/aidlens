import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadRates, loadRap, searchSchools, getPrograms } from '../engine/data.js';

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));

test('rates.json: 2026-27 undergraduate and Parent PLUS rates and fees', async () => {
  const r = await loadRates();
  assert.equal(r.interest.undergradSubsidized.aprPct, 6.52);
  assert.equal(r.interest.undergradUnsubsidized.aprPct, 6.52);
  assert.equal(r.interest.parentPlus.aprPct, 9.07);
  assert.equal(r.originationFeePct.subsidized.value, 1.057);
  assert.equal(r.originationFeePct.parentPlus.value, 4.228);
  assert.match(r.retrieved, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(r.source, /^https:\/\/studentaid\.gov/);
});

test('rap.json: parameters present', async () => {
  const p = await loadRap();
  assert.equal(p.rap.baseBands.bands.length, 10);
  assert.equal(p.rap.dependentReductionMonthly.value, 50);
  assert.equal(p.rap.minMonthly.value, 10);
  assert.equal(p.rap.maxRepaymentYears.value, 30);
  assert.equal(p.standardNewLoans.tiers.length, 4);
  assert.match(p.retrieved, /^\d{4}-\d{2}-\d{2}$/);
});

test('every unverified number is flagged and every verified flag is boolean', async () => {
  const walk = (o, path = '') => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'verified') assert.equal(typeof v, 'boolean', path); else walk(v, `${path}.${k}`); } };
  walk(await loadRates()); walk(await loadRap());
  assert.equal((await loadRates()).private.verified, false);
});

test('searchSchools finds well-known schools', async () => {
  const uiuc = await searchSchools('uiuc', 5);
  assert.ok(uiuc.some((s) => s.unitid === 145637 && /Illinois Urbana/.test(s.name)));
  const st = await searchSchools('stanford', 5);
  assert.equal(st[0].name, 'Stanford University');
  assert.deepEqual(Object.keys(st[0]).sort(), ['city', 'name', 'state', 'unitid']);
  assert.ok((await searchSchools('mit', 3)).some((s) => /Massachusetts Institute of Technology/.test(s.name)));
  assert.deepEqual(await searchSchools('', 5), []);
  assert.deepEqual(await searchSchools('zzzzqqq', 5), []);
  assert.ok((await searchSchools('university', 7)).length === 7);
});

test('getPrograms returns bachelor-level programs with earnings', async () => {
  const p = await getPrograms(145637);
  assert.ok(p.length > 20);
  for (const x of p) {
    assert.equal(x.credlev, 3);
    assert.ok(x.earn1yr > 0 || x.earn4yr > 0);
    for (const k of ['cip4', 'title', 'earn1yr', 'earn4yr', 'debtMedian', 'n']) assert.ok(k in x, k);
  }
  assert.deepEqual(await getPrograms(1), []);
});

test('data files carry source and retrieved, and the data directory stays small', async () => {
  const files = ['rates.json', 'rap.json', 'schools.json', 'earnings_dispersion.json', ...(await readdir(`${dataDir}fos`)).map((f) => `fos/${f}`)];
  let bytes = 0;
  for (const f of files) {
    const j = JSON.parse(await readFile(dataDir + f, 'utf8'));
    assert.ok(j.source, `${f} source`);
    assert.match(j.retrieved, /^\d{4}-\d{2}-\d{2}$/, `${f} retrieved`);
    bytes += (await stat(dataDir + f)).size;
  }
  assert.ok(bytes < 25 * 1024 * 1024, `data is ${bytes} bytes`);
  const schools = JSON.parse(await readFile(`${dataDir}schools.json`, 'utf8'));
  assert.ok(schools.schools.length > 1500);
});
