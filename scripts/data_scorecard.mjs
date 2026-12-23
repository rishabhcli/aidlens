// Builds data/schools.json, data/fos/*.json and data/earnings_dispersion.json from the
// College Scorecard bulk files (collegescorecard.ed.gov/data, no API key).
// Usage: node scripts/data_scorecard.mjs [rawDir]   (default ~/hackathons/aidlens-raw)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RAW = process.argv[2] || path.join(os.homedir(), 'hackathons', 'aidlens-raw');
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
const FOS_CSV = path.join(RAW, 'fos', 'Most-Recent-Cohorts-Field-of-Study.csv');
const INST_CSV = path.join(RAW, 'inst', 'Most-Recent-Cohorts-Institution.csv');
const FOS_URL = 'https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Field-of-Study_10152026.zip';
const INST_URL = 'https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_11022026.zip';
const SHARDS = 32;
const retrieved = new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD

// Minimal RFC 4180 CSV reader; calls onRow(array) for each record.
function readCsv(file, onRow) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let field = '', row = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); field = ''; onRow(row); row = []; }
    else field += c;
  }
  if (field || row.length) { row.push(field); onRow(row); }
}
const num = (v) => (v !== undefined && v !== '' && v !== 'NULL' && v !== 'PS' && Number.isFinite(Number(v)) ? Number(v) : null);
function indexer(header) { const m = {}; header.forEach((h, i) => (m[h] = i)); return m; }

// 1. Programs: bachelor's (CREDLEV 3) with at least one non-null earnings figure.
const byShard = Array.from({ length: SHARDS }, () => ({}));
const unitsWithPrograms = new Set();
let fosRows = 0, kept = 0, H;
readCsv(FOS_CSV, (r) => {
  if (!H) { H = indexer(r); return; }
  if (r.length < 10) return;
  fosRows++;
  if (r[H.CREDLEV] !== '3') return;
  const earn1yr = num(r[H.EARN_MDN_1YR]);
  const earn4yr = num(r[H.EARN_MDN_4YR]);
  if (earn1yr === null && earn4yr === null) return;
  const unitid = Number(r[H.UNITID]);
  if (!Number.isInteger(unitid)) return; // rows with UNITID == NA have no school to attach to
  const n = num(r[H.EARN_COUNT_WNE_4YR]) ?? num(r[H.EARN_COUNT_WNE_1YR]);
  const p = {
    unitid, cip4: r[H.CIPCODE], title: r[H.CIPDESC].replace(/\.$/, ''), credlev: 3,
    earn1yr, earn4yr, debtMedian: num(r[H.DEBT_ALL_STGP_EVAL_MDN]), n,
    completers: num(r[H.IPEDSCOUNT1]),
  };
  const shard = byShard[unitid % SHARDS];
  (shard[unitid] ||= []).push(p);
  unitsWithPrograms.add(unitid);
  kept++;
});

// 2. Institutions: names plus earnings dispersion.
const schools = [];
const sig = { p6: [], p10: [] };
let IH;
readCsv(INST_CSV, (r) => {
  if (!IH) { IH = indexer(r); return; }
  if (r.length < 10) return;
  const unitid = Number(r[IH.UNITID]);
  if (unitsWithPrograms.has(unitid)) schools.push({ unitid, name: r[IH.INSTNM], city: r[IH.CITY], state: r[IH.STABBR] });
  if (r[IH.PREDDEG] === '3') {
    for (const [k, suf] of [['p6', 'P6'], ['p10', 'P10']]) {
      const a = num(r[IH['PCT25_EARN_WNE_' + suf]]), b = num(r[IH['PCT75_EARN_WNE_' + suf]]);
      if (a && b && a > 0 && b > a) sig[k].push(Math.log(b / a) / (2 * 0.6744897501960817));
    }
  }
});
schools.sort((a, b) => a.name.localeCompare(b.name));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r4 = (x) => Math.round(x * 10000) / 10000;

fs.mkdirSync(path.join(OUT, 'fos'), { recursive: true });
for (const f of fs.readdirSync(path.join(OUT, 'fos'))) fs.unlinkSync(path.join(OUT, 'fos', f));
const fosSource = {
  url: FOS_URL, file: 'Most-Recent-Cohorts-Field-of-Study.csv',
  filter: 'CREDLEV == 3 (Bachelor\'s Degree) and at least one of EARN_MDN_1YR, EARN_MDN_4YR is a number (PS/NULL dropped)',
  columns: {
    unitid: 'UNITID', cip4: 'CIPCODE', title: 'CIPDESC (trailing period removed)', credlev: 'CREDLEV',
    earn1yr: 'EARN_MDN_1YR (median earnings of graduates working and not enrolled 1 year after completing)',
    earn4yr: 'EARN_MDN_4YR (median earnings of graduates working and not enrolled 4 years after completing)',
    debtMedian: 'DEBT_ALL_STGP_EVAL_MDN (median student federal loan debt column in the Scorecard field-of-study file; STGP = Stafford and Grad PLUS by the Scorecard naming convention, which excludes Parent PLUS)',
    n: 'EARN_COUNT_WNE_4YR, else EARN_COUNT_WNE_1YR (null if suppressed)',
    completers: 'IPEDSCOUNT1',
  },
  shardRule: `unitid % ${SHARDS}, file name zero-padded to 2 digits`,
  definitions: 'https://collegescorecard.ed.gov/data/glossary',
  notes: 'Per the Scorecard glossary, field-of-study earnings cover individuals who received federal financial aid, completed the award, and were working and not enrolled in the year measured; the 4-year median is measured in the fourth full year after completion (pooled 2017-18 and 2018-19 award years, calendar years 2022 and 2023, inflation-adjusted to 2024 dollars). Values suppressed for privacy (PS) or unavailable (NA, NULL) are dropped, not zero-filled.',
};
for (let i = 0; i < SHARDS; i++) {
  const name = String(i).padStart(2, '0') + '.json';
  fs.writeFileSync(path.join(OUT, 'fos', name), JSON.stringify({ source: fosSource, retrieved, programs: byShard[i] }));
}
fs.writeFileSync(path.join(OUT, 'schools.json'), JSON.stringify({
  source: { url: INST_URL, file: 'Most-Recent-Cohorts-Institution.csv', columns: { unitid: 'UNITID', name: 'INSTNM', city: 'CITY', state: 'STABBR' },
    filter: 'institutions that have at least one program in data/fos' },
  retrieved, shards: SHARDS, shardRule: `unitid % ${SHARDS}`, schools,
}));
fs.writeFileSync(path.join(OUT, 'earnings_dispersion.json'), JSON.stringify({
  source: { url: INST_URL, columns: ['PCT25_EARN_WNE_P6', 'PCT75_EARN_WNE_P6', 'PCT25_EARN_WNE_P10', 'PCT75_EARN_WNE_P10'],
    filter: 'PREDDEG == 3 (predominantly bachelor\'s) institutions with numeric percentiles' },
  retrieved,
  method: 'Per institution sigma = ln(P75/P25) / (2 * 0.67449), the lognormal sigma implied by the interquartile range of earnings. Value below is the median of those sigmas across institutions. Institution-level figures cover all students who entered, completers and non-completers, so they likely overstate the spread among graduates.',
  sigmaP6: r4(median(sig.p6)), nP6: sig.p6.length,
  sigmaP10: r4(median(sig.p10)), nP10: sig.p10.length,
}, null, 1));
console.log(JSON.stringify({ fosRows, kept, schools: schools.length, sigmaP6: median(sig.p6), sigmaP10: median(sig.p10) }));
