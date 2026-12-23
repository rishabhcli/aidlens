// AidLens UI. Plain ES modules, no build step. All dollar math is in engine/*.
import { parseLetterText, COST_FIELDS } from '../engine/parse.js';
import { extractWithLLM, DEFAULT_ENDPOINT, DEFAULT_MODEL } from './extract.js';
import { loadEngine } from './adapter.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => (Number.isFinite(n) ? (n < 0 ? '-' : '') + '$' + Math.round(Math.abs(n)).toLocaleString('en-US') : 'n/a');
const pct = (x) => (Number.isFinite(x) ? (x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0) + '%' : 'n/a');

const KIND_LABEL = {
  grant: 'Grant',
  scholarship: 'Scholarship',
  work_study: 'Work-study',
  loan_sub: 'Subsidized loan',
  loan_unsub: 'Unsubsidized loan',
  loan_parent_plus: 'Parent PLUS loan',
  loan_private: 'Private loan',
  unknown: 'Unclear',
};
const KIND_TAG = {
  grant: ['free', 'free money'], scholarship: ['free', 'free money'],
  work_study: ['work', 'earned, not credited'],
  loan_sub: ['debt', 'must repay'], loan_unsub: ['debt', 'must repay'],
  loan_parent_plus: ['debt', 'must repay'], loan_private: ['debt', 'must repay'],
  unknown: ['work', 'check this'],
};
const COST_LABEL = { tuition: 'Tuition', fees: 'Fees', housing: 'Housing', food: 'Food', books: 'Books and supplies', transport: 'Transportation', personal: 'Personal expenses', other: 'Other' };
const PERIOD_LABEL = { year: 'per year', semester: 'per semester', quarter: 'per quarter', total4yr: 'total, 4 years' };
const PERIOD_MULT = { year: 1, semester: 2, quarter: 3, total4yr: 0.25 };

// The engine classifies by label keywords, so an override sends a canonical label.
export const CANON_LABEL = { grant: "Grant", scholarship: "Scholarship", work_study: "Federal Work-Study", loan_sub: "Direct Subsidized Loan", loan_unsub: "Direct Unsubsidized Loan", loan_parent_plus: "Parent PLUS Loan", loan_private: "Private loan", unknown: "Unidentified item" };

const state = {
  eng: null,
  sampleId: null,
  sampleText: '',
  school: '',
  items: [],
  costs: {},
  extraction: null,
  picked: null,
  programs: [],
  analyses: [],
  last: null,
};

/* ---------- boot ---------- */
async function boot() {
  restoreSession();
  bindStatic();
  const res = await loadEngine();
  state.eng = res.eng;
  if (res.error) banner(`The calculation engine did not load (${res.error}). Reading letters still works; results need the engine files.`);
  if (location.protocol === 'file:') banner('Open this page through a web server (for example python3 -m http.server) so the sample files and data can load.');
  loadSourceList();
}

function banner(msg) {
  const b = $('#banner');
  b.textContent = msg;
  b.hidden = !msg;
}

function restoreSession() {
  try {
    $('#llm-key').value = sessionStorage.getItem('aidlens.key') || '';
    $('#llm-model').value = sessionStorage.getItem('aidlens.model') || DEFAULT_MODEL;
    $('#llm-endpoint').value = sessionStorage.getItem('aidlens.endpoint') || DEFAULT_ENDPOINT;
    if ($('#llm-key').value) $('.key-box').open = true;
  } catch { /* sessionStorage blocked: fine */ }
}

function bindStatic() {
  $('#tab-analyze').addEventListener('click', () => showView('analyze'));
  $('#tab-compare').addEventListener('click', () => showView('compare'));
  $$('[data-sample]').forEach((b) => b.addEventListener('click', () => loadSample(b.dataset.sample)));
  $('#letter-text').addEventListener('input', () => {
    if ($('#letter-text').value !== state.sampleText) {
      state.sampleId = null;
      $$('[data-sample]').forEach((b) => b.classList.remove('on'));
    }
  });
  for (const [id, k] of [['llm-key', 'key'], ['llm-model', 'model'], ['llm-endpoint', 'endpoint']]) {
    $('#' + id).addEventListener('input', () => {
      try { sessionStorage.setItem('aidlens.' + k, $('#' + id).value); } catch { /* ignore */ }
    });
  }
  $('#btn-extract').addEventListener('click', onExtract);
  $('#add-item').addEventListener('click', () => {
    state.items.push({ label: '', amount: 0, period: 'year' });
    renderItems();
  });
  $('#school-name').addEventListener('input', (e) => { state.school = e.target.value; });
  $('#school-q').addEventListener('input', debounce(onSchoolSearch, 160));
  $('#school-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const li = $('#school-results li[data-i]'); if (li) li.click(); } });
  $('#major').addEventListener('change', onMajor);
  $('#btn-run').addEventListener('click', onRun);
}

function showView(v) {
  $('#view-analyze').hidden = v !== 'analyze';
  $('#view-compare').hidden = v !== 'compare';
  $('#tab-analyze').classList.toggle('on', v === 'analyze');
  $('#tab-compare').classList.toggle('on', v === 'compare');
  $('#tab-analyze').setAttribute('aria-pressed', v === 'analyze');
  $('#tab-compare').setAttribute('aria-pressed', v === 'compare');
  if (v === 'compare') renderCompare();
  window.scrollTo({ top: 0 });
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/* ---------- step 1: letter and extraction ---------- */
async function loadSample(id) {
  $('#extract-status').textContent = 'Loading sample...';
  try {
    const r = await fetch(`samples/letter-${id}.txt`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    $('#letter-text').value = text;
    state.sampleId = id;
    state.sampleText = text;
    $$('[data-sample]').forEach((b) => b.classList.toggle('on', b.dataset.sample === id));
    $('#extract-status').textContent = '';
    await onExtract();
  } catch (e) {
    $('#extract-status').textContent = 'Could not load the sample (' + e.message + ').';
  }
}

async function onExtract() {
  const text = $('#letter-text').value.trim();
  const status = $('#extract-status');
  if (!text) { status.textContent = 'Paste a letter or pick a sample first.'; return; }
  const apiKey = $('#llm-key').value.trim();
  const rulesOnly = $('#rules-only').checked;
  const model = $('#llm-model').value.trim() || DEFAULT_MODEL;
  const endpoint = $('#llm-endpoint').value.trim() || DEFAULT_ENDPOINT;
  const btn = $('#btn-extract');
  btn.disabled = true;
  let ex;
  try {
    if (!rulesOnly && apiKey) {
      status.textContent = 'Asking the model to read the letter...';
      ex = await extractWithLLM(text, { apiKey, model, endpoint });
    } else if (!rulesOnly && state.sampleId && $('#letter-text').value === state.sampleText) {
      status.textContent = 'Loading saved model output...';
      const r = await fetch(`samples/letter-${state.sampleId}.llm.json`);
      if (!r.ok) throw new Error('missing saved output');
      const j = await r.json();
      ex = { ...j, path: 'saved' };
    } else {
      ex = { ...parseLetterText(text), path: 'rules' };
    }
  } catch (e) {
    ex = { ...parseLetterText(text), path: 'rules', fallbackReason: String(e.message || e) };
  }
  btn.disabled = false;
  status.textContent = '';
  applyExtraction(ex);
}

function titleCase(s) {
  if (!s || s !== s.toUpperCase()) return s || '';
  const small = new Set(['of', 'the', 'and', 'at', 'for']);
  return s.toLowerCase().split(' ').map((w, i) => (i && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

function applyExtraction(ex) {
  state.extraction = ex;
  state.school = titleCase(ex.school);
  state.items = (ex.items || []).map((i) => ({ label: i.label, amount: i.amount, period: i.period || 'year', llmKind: i.llmKind || i.kind }));
  state.costs = {};
  for (const k of COST_FIELDS) if (ex.costs && ex.costs[k] > 0) state.costs[k] = ex.costs[k];
  $('#school-name').value = state.school;
  renderPathNote();
  renderItems();
  renderCosts();
  for (const id of ['step-confirm', 'step-school']) $('#' + id).hidden = false;
  $('#results').hidden = true;
  $('#step-confirm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderPathNote() {
  const ex = state.extraction;
  const el = $('#path-note');
  el.className = 'pathnote';
  const conf = Number.isFinite(ex.confidence) ? ` Reader confidence ${Math.round(ex.confidence * 100)}%.` : '';
  if (ex.path === 'llm') {
    el.textContent = `Read live by ${ex.model} (${ex.endpoint}). Every amount it returned was matched to a number in the letter.${conf} Confirm each line below.`;
  } else if (ex.path === 'saved') {
    el.textContent = `Saved output from ${ex.model} (${ex.endpoint}), run ${ex.date} on this synthetic sample. Enter a key under "live language model" to run it again.${conf} Confirm each line below.`;
  } else {
    el.classList.add('rules');
    const why = ex.fallbackReason ? ` The model path failed (${ex.fallbackReason}), so this is the fallback.` : '';
    el.textContent = `Read by the rule-based reader, no model involved.${why}${conf} Rule-based reading can miss lines, so check every row.`;
  }
}

/* ---------- step 2: confirm table ---------- */
function classify(it) {
  const e = state.eng;
  if (e?.classifyItem && it.label && it.amount > 0) {
    try {
      const c = e.classifyItem({ label: it.kind ? CANON_LABEL[it.kind] : it.label, amount: Number(it.amount), period: it.period });
      return it.kind ? { ...c, label: it.label, overridden: true, confidence: 1 } : c;
    } catch { /* fall through */ }
  }
  const kind = it.kind || it.llmKind || 'unknown';
  return { label: it.label, amount: it.amount, annual: Number(it.amount) * (PERIOD_MULT[it.period] || 1), kind, free: kind === 'grant' || kind === 'scholarship', confidence: 0.5 };
}

function confChip(c) {
  const v = c.confidence ?? 0;
  if (c.overridden) return '<span class="conf hi">set by you</span>';
  if (c.kind === 'unknown' || v < 0.6) return '<span class="conf lo">check this</span>';
  if (v < 0.85) return '<span class="conf mid">likely</span>';
  return '<span class="conf hi">clear</span>';
}

function rowCells(i) {
  const it = state.items[i];
  const c = classify(it);
  const [tcls, ttxt] = KIND_TAG[c.kind] || KIND_TAG.unknown;
  return { kind: `<span class="tag ${tcls}">${esc(KIND_LABEL[c.kind] || c.kind)}</span> <span class="muted small">${esc(ttxt)}</span>`, annual: usd(c.annual), conf: confChip(c) };
}

function renderItems() {
  const tb = $('#items tbody');
  tb.innerHTML = '';
  state.items.forEach((it, i) => {
    const tr = document.createElement('tr');
    const cells = rowCells(i);
    tr.innerHTML = `
      <td data-label="Line on the letter"><input type="text" value="${esc(it.label)}" aria-label="Line label" data-f="label"></td>
      <td class="num" data-label="Amount"><input type="number" min="0" step="1" value="${esc(it.amount)}" aria-label="Amount" data-f="amount"></td>
      <td data-label="Period"><select aria-label="Period" data-f="period">${Object.entries(PERIOD_LABEL).map(([k, v]) => `<option value="${k}" ${k === it.period ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td data-label="What it is"><div class="kindcell">${cells.kind}</div>
        <select aria-label="Override what this is" data-f="kind" class="kindsel"><option value="">Detected kind</option>${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}" ${it.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td class="num annual" data-label="Per year">${cells.annual}</td>
      <td class="confcell" data-label="Check">${cells.conf}</td>
      <td><button class="xbtn" type="button" aria-label="Remove this line" data-rm="1">&times;</button></td>`;
    tr.addEventListener('input', (e) => {
      const f = e.target.dataset.f;
      if (!f) return;
      if (f === 'amount') it.amount = Number(e.target.value);
      else if (f === 'kind') it.kind = e.target.value || undefined;
      else it[f] = e.target.value;
      const c = rowCells(i);
      $('.kindcell', tr).innerHTML = c.kind;
      $('.annual', tr).innerHTML = c.annual;
      $('.confcell', tr).innerHTML = c.conf;
    });
    $('[data-rm]', tr).addEventListener('click', () => { state.items.splice(i, 1); renderItems(); });
    tb.appendChild(tr);
  });
  if (!state.items.length) tb.innerHTML = '<tr><td colspan="7" class="muted">No aid lines were found. Add them with "Add a line".</td></tr>';
}

function renderCosts() {
  const box = $('#costs');
  box.innerHTML = COST_FIELDS.map((k) => `<div><label for="cost-${k}">${COST_LABEL[k]}</label><input id="cost-${k}" data-k="${k}" type="number" min="0" step="1" value="${state.costs[k] ?? ''}" placeholder="not shown"></div>`).join('');
  box.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    const v = Number(e.target.value);
    if (e.target.value === '' || !(v > 0)) delete state.costs[k];
    else state.costs[k] = v;
  });
}

/* ---------- step 3: school and major ---------- */
async function onSchoolSearch() {
  const q = $('#school-q').value.trim();
  const ul = $('#school-results');
  if (q.length < 2 || !state.eng?.searchSchools) { ul.hidden = true; return; }
  let list = [];
  try { list = await state.eng.searchSchools(q, 8); } catch (e) { banner('School search failed: ' + e.message); }
  ul.innerHTML = list.map((s, i) => `<li role="option" data-i="${i}">${esc(s.name)} <span class="muted small">${esc(s.city)}, ${esc(s.state)}</span></li>`).join('') || '<li class="muted">No match in the Scorecard bachelor\'s program data.</li>';
  ul.hidden = false;
  $$('li[data-i]', ul).forEach((li) => li.addEventListener('click', () => pickSchool(list[Number(li.dataset.i)])));
}

async function pickSchool(s) {
  state.picked = s;
  $('#school-results').hidden = true;
  $('#school-q').value = s.name;
  $('#school-picked').textContent = `${s.name}, ${s.city}, ${s.state} (Scorecard unit ID ${s.unitid})`;
  const sel = $('#major');
  sel.disabled = true;
  sel.innerHTML = '<option>Loading programs...</option>';
  try {
    const ps = await state.eng.getPrograms(s.unitid);
    state.programs = ps.filter((p) => Number.isFinite(p.earn4yr) || Number.isFinite(p.earn1yr)).sort((a, b) => a.title.localeCompare(b.title));
  } catch (e) {
    state.programs = [];
    banner('Could not load programs: ' + e.message);
  }
  sel.innerHTML = '<option value="">Choose a major</option>' + state.programs.map((p, i) => `<option value="${i}">${esc(p.title)}</option>`).join('');
  sel.disabled = !state.programs.length;
  $('#major-note').textContent = state.programs.length ? `${state.programs.length} programs with published earnings.` : 'No bachelor\'s programs with published earnings for this school.';
  $('#btn-run').disabled = true;
}

function onMajor() {
  const v = $('#major').value;
  const p = state.programs[Number(v)];
  $('#btn-run').disabled = !p;
  $('#major-note').textContent = p ? `Median earnings after graduating: ${usd(p.earn1yr)} (1 year), ${usd(p.earn4yr)} (4 years). Typical borrowing by completers: ${usd(p.debtMedian)}. Based on ${p.n ? p.n + ' graduates' : 'a suppressed count'}. Source: College Scorecard.` : '';
}

/* ---------- results ---------- */
async function onRun() {
  const p = state.programs[Number($('#major').value)];
  if (!p || !state.eng) return;
  const status = $('#run-status');
  status.textContent = 'Running the numbers...';
  $('#btn-run').disabled = true;
  try {
    const items = state.items.filter((i) => i.label && Number(i.amount) > 0).map((i) => ({ label: i.kind ? CANON_LABEL[i.kind] : i.label, amount: Number(i.amount), period: i.period }));
    const r = await state.eng.analyze({ school: state.school, costs: { ...state.costs }, items }, p);
    r.letterName = state.school || 'Untitled letter';
    r.college = state.picked;
    r.programTitle = p.title;
    r.program = p;
    r.path = state.extraction?.path;
    state.last = r;
    renderResults(r);
    status.textContent = '';
  } catch (e) {
    console.error(e);
    status.textContent = 'Something went wrong: ' + e.message;
  }
  $('#btn-run').disabled = false;
}

function srcLine(t) { return `<p class="src">${t}</p>`; }

function renderResults(r) {
  const el = $('#results');
  const s = r.summary;
  const warn = s.warnings || [];
  const noLoans = !(r.balance > 0);
  const missing = ['housing', 'food', 'books', 'transport'].filter((k) => !(s.costs?.[k] > 0));
  el.innerHTML = `
    <div class="res-head">
      <div><h2 id="h-results">${esc(r.letterName)}: what it will really cost</h2>
      <p>${esc(r.programTitle)} at ${esc(r.college.name)}. Dollar figures are per year unless marked.</p></div>
      <div class="actions"><button id="btn-compare" class="primary" type="button" style="margin-top:0">Add to compare</button></div>
    </div>

    <div class="versus">
      <div class="metric bad"><p class="lab">What the letter implies you owe</p><p class="val">${usd(r.letterImplied)}</p>
        <p class="sub muted">Costs listed minus every aid line, loans and work-study included, the way a letter adds it up.</p>
        ${srcLine('Your confirmed lines: costs listed ' + usd(s.coa) + ' minus aid listed ' + usd(r.allAid) + '.')}</div>
      <div class="metric key"><p class="lab">True net price</p><p class="val">${usd(s.netPrice)}</p>
        <p class="sub muted">Cost of attendance (${usd(s.coa)}) minus free money (${usd(s.giftAid)}). ${usd(r.loansTotal)} of the rest is borrowed.</p>
        ${srcLine('engine/aid.js summarizeLetter. Loans and work-study are not free money, so they are not subtracted.')}</div>
    </div>
    ${missing.length ? `<p class="callout">This letter lists no ${listJoin(missing.map((k) => COST_LABEL[k].toLowerCase()))}. The true net price above only covers the cost lines that were entered, so the real figure is higher. Add those costs in step 2 and run again.</p>` : ''}

    <div class="metrics">
      <div class="metric"><p class="lab">Cash gap after gift aid and loans</p><p class="val">${usd(s.cashGap)}</p>${srcLine('Cost of attendance minus gift aid minus all loans, never below zero. Work-study is left out because it has to be earned. engine/aid.js.')}</div>
      <div class="metric"><p class="lab">Debt when repayment starts</p><p class="val">${noLoans ? '$0' : usd(r.balance)}</p><p class="sub muted">${esc(r.loanBreakdown)}</p>${srcLine(noLoans ? 'No loans were found on this letter.' : `Borrowed ${usd(r.borrowed)} over 4 years plus ${usd(r.interestAdded)} interest that builds up before repayment (${esc(r.aprNote)}). engine/loans.js balanceAtRepayment, rates from data/rates.json.`)}</div>
      <div class="metric"><p class="lab">Typical earnings used</p><p class="val sm">${usd(r.income.year1Median)} / ${usd(r.income.year4Median)}</p><p class="sub muted">year 1 / year 4 after graduating</p>${srcLine('Median earnings for ' + esc(r.programTitle) + ' graduates, College Scorecard (' + (r.program.n ? r.program.n + ' graduates' : 'count suppressed') + ').')}</div>
      <div class="metric"><p class="lab">Monthly payment, standard plan</p><p class="val">${noLoans ? '$0' : usd(r.stdMonthly)}</p><p class="sub muted">Over 10% of income in ${pct(r.shareStd)} of outcomes</p>${srcLine(`Tiered Standard on the student's federal loans (plus any private loans). Term ${r.std.termYearsStudent || 0} yr. engine/loans.js.`)}</div>
      <div class="metric"><p class="lab">Monthly payment, RAP (median / worst 10%)</p><p class="val sm">${noLoans ? '$0' : usd(r.rapMonthly) + ' / ' + usd(r.sim.p90Monthly)}</p><p class="sub muted">Over 10% of income in ${pct(r.shareRap)} of outcomes</p>${srcLine('Repayment Assistance Plan for the student federal loans. First-year payment across ' + Number(r.nSims).toLocaleString() + ' simulated graduates. engine/montecarlo.js.')}</div>
      ${r.parentPlusMonthly > 0 ? `<div class="metric"><p class="lab">Parent PLUS payment (your parents)</p><p class="val">${usd(r.parentPlusMonthly)}</p><p class="sub muted">Per month, standard plan, term ${r.std.termYearsParentPlus || 0} yr. Not counted against your income.</p>${srcLine('Parent PLUS is not eligible for RAP. engine/loans.js standardPlan.')}</div>` : ''}
      <div class="metric"><p class="lab">RAP: balance forgiven</p><p class="val">${noLoans ? 'n/a' : pct(r.rapPlan.shareWithForgiveness)}</p><p class="sub muted">of outcomes where RAP forgives a remaining balance</p>${srcLine('RAP rules from data/rap.json (34 CFR 685.209), applied month by month in engine/loans.js simulateRepayment.')}</div>
    </div>

    <div class="split">
      <div class="card">
        <h2>How heavy the payments are across outcomes</h2>
        <div class="seg" role="group" aria-label="Repayment plan"><button type="button" class="chip-btn on" data-plan="rap">RAP</button><button type="button" class="chip-btn" data-plan="standard">Standard plan</button></div>
        <div id="hist-slot">${histogramSVG(r, 'rap')}</div>
        <p class="muted small">Each bar counts simulated graduates (earnings drawn around the program median) by first-year payment as a share of their own year-1 income. The last bar also holds the highest 1%. Source: engine/montecarlo.js.</p>
      </div>
      <div class="card">
        <h2>Where the money comes from</h2>
        <table class="breakdown"><tbody>${breakdownRows(r)}</tbody></table>
      </div>
    </div>

    <div class="card">
      <h2>Warnings in plain words</h2>
      <ul class="warnlist">${warn.length ? warn.map((w) => `<li><span class="code">${esc(WARNING_TITLE[w.code] || w.code)}</span>${esc(plainWarning(w))}</li>`).join('') : '<li class="ok">No warnings from the checks. Still confirm every line against your letter.</li>'}</ul>
    </div>

    <div class="card assump">
      <h2>Assumptions and sources</h2>
      <ul>${(r.sim.assumptions || []).map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
      <ul>
        <li>Program earnings: College Scorecard field-of-study data for ${esc(r.programTitle)} at ${esc(r.college.name)}: median ${usd(r.program.earn1yr)} one year after completion, ${usd(r.program.earn4yr)} four years after. These describe past graduates, not you.</li>
        <li>Scorecard median debt for completers of this program: ${usd(r.program.debtMedian)} (federal Stafford and Grad PLUS loans only). Your letter's debt above is computed from the lines you confirmed.</li>
      </ul>
      <div id="sources-slot">${sourcesHTML()}</div>
    </div>`;
  el.hidden = false;
  $('#btn-compare').addEventListener('click', addToCompare);
  $$('[data-plan]', el).forEach((b) => b.addEventListener('click', () => {
    $$('[data-plan]', el).forEach((x) => x.classList.toggle('on', x === b));
    $('#hist-slot').innerHTML = histogramSVG(r, b.dataset.plan);
  }));
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const missingCosts = (r) => ['housing', 'food', 'books', 'transport'].filter((k) => !(r.summary.costs?.[k] > 0)).map((k) => COST_LABEL[k].toLowerCase());
const WARNING_TITLE = {
  PLUS_COUNTED_AS_AID: "Parent PLUS is a loan, not aid",
  MISSING_INDIRECT_COSTS: "Costs missing from the letter",
  LOAN_LABELED_AS_AWARD: "A loan is labeled like an award",
  WORK_STUDY_NOT_GUARANTEED: "Work-study is not money on your bill",
  UNKNOWN_ITEM: "A line could not be identified",
};
const WARNING_FALLBACK = {
  UNKNOWN_ITEM: "Set what the line is in the table above and run again.",
};
function plainWarning(w) { return w.message || WARNING_FALLBACK[w.code] || w.code; }
const listJoin = (xs) => (xs.length > 1 ? xs.slice(0, -1).join(", ") + " or " + xs[xs.length - 1] : xs[0] || "");

function breakdownRows(r) {
  const s = r.summary;
  const rows = [
    ['Full cost of attendance', s.coa],
    ['Free money: grants and scholarships', -s.giftAid],
    ['True net price', s.netPrice, true],
    ['Federal subsidized loans', s.loans.sub],
    ['Federal unsubsidized loans', s.loans.unsub],
    ['Parent PLUS loans', s.loans.parentPlus],
    ['Private loans', s.loans.private],
    ['Work-study (earned through a job)', s.workStudy],
    ['Cash gap', s.cashGap, true],
  ];
  return rows.map(([l, v, t]) => `<tr class="${t ? 'total' : ''}"><td>${l}</td><td>${usd(v)}</td></tr>`).join('');
}

function sourcesHTML() {
  const list = state.sources || [];
  if (!list.length) return '';
  return `<h3>Data files</h3><ul>${list.map((s) => `<li>${esc(s.name)}: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a> (retrieved ${esc(s.retrieved || 'n/a')})</li>`).join('')}</ul>`;
}

async function loadSourceList() {
  const files = [['Loan rates and fees', 'data/rates.json'], ['Repayment plans', 'data/rap.json'], ['Schools and programs', 'data/schools.json'], ['Earnings dispersion', 'data/earnings_dispersion.json']];
  state.sources = [];
  await Promise.all(files.map(async ([name, f]) => {
    try {
      const j = await (await fetch(f)).json();
      const src = j.source;
      const url = typeof src === 'string' ? src : src?.url;
      if (url) state.sources.push({ name, url, retrieved: j.retrieved });
    } catch { /* optional */ }
  }));
  state.sources.sort((a, b) => files.findIndex((x) => x[0] === a.name) - files.findIndex((x) => x[0] === b.name));
}

/* ---------- histogram (inline SVG) ---------- */
// engine histogram: x = lower edge of each bin, in percent of year-1 gross income
// (first-year total monthly payment x 12 / income x 100). Last bin also holds values above the 99th percentile.
function histogramSVG(r, mode = 'rap') {
  const h = r.histograms?.[mode];
  if (!h || !h.length || !(r.balance > 0)) return '<p class="muted">No loans on this letter, so there is no payment to simulate.</p>';
  if (h.length === 1) return `<p class="muted">Every simulated outcome has the same payment burden, ${h[0].x}% of income.</p>`;
  const W = 560, H = 230, m = { l: 46, r: 12, t: 14, b: 40 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const maxN = Math.max(...h.map((b) => b.n));
  const step = h[1].x - h[0].x;
  const xMin = h[0].x, xMax = h[h.length - 1].x + step;
  const sx = (x) => m.l + ((x - xMin) / (xMax - xMin)) * iw;
  const bw = Math.max(1, iw / h.length - 1.5);
  const total = h.reduce((a, b) => a + b.n, 0);
  const bars = h.map((b) => {
    const bh = maxN ? (b.n / maxN) * ih : 0;
    const over = b.x >= 10;
    return `<rect class="bar${over ? ' over' : ''}" x="${sx(b.x).toFixed(1)}" y="${(m.t + ih - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}"><title>${b.x.toFixed(1)}% to ${(b.x + step).toFixed(1)}% of income: ${b.n} of ${total} simulated graduates</title></rect>`;
  }).join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * (xMax - xMin));
  const tickEls = ticks.map((t) => `<line class="axis" x1="${sx(t).toFixed(1)}" x2="${sx(t).toFixed(1)}" y1="${m.t + ih}" y2="${m.t + ih + 4}"/><text x="${sx(t).toFixed(1)}" y="${m.t + ih + 18}" text-anchor="middle">${t.toFixed(0)}%</text>`).join('');
  const thr = xMin < 10 && xMax > 10 ? `<line class="marker" x1="${sx(10).toFixed(1)}" x2="${sx(10).toFixed(1)}" y1="${m.t}" y2="${m.t + ih}"/><text x="${Math.min(W - 70, sx(10) + 5).toFixed(1)}" y="${m.t + 10}">10% line</text>` : '';
  const share = mode === 'rap' ? r.shareRap : r.shareStd;
  return `<svg class="hist" viewBox="0 0 ${W} ${H}" role="img" aria-label="Histogram of first-year loan payments as a percent of income under ${mode === 'rap' ? 'RAP' : 'the standard plan'}. ${pct(share)} of simulated graduates pay more than 10 percent.">
    <line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}"/>
    <line class="axis" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${m.t + ih}"/>
    <text x="${m.l - 6}" y="${m.t + 10}" text-anchor="end">${maxN}</text><text x="${m.l - 6}" y="${m.t + ih}" text-anchor="end">0</text>
    <text x="12" y="${m.t + ih / 2}" transform="rotate(-90 12 ${m.t + ih / 2})" text-anchor="middle">graduates</text>
    ${bars}${tickEls}${thr}
    <text x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">first-year loan payments as a share of income</text></svg>
    <div class="legend"><span><i style="background:#8ec3bb"></i>10% of income or less</span><span><i style="background:#d29a94"></i>over 10% of income</span><span>${pct(share)} of ${Number(r.nSims).toLocaleString()} simulated graduates are over the line</span></div>`;
}

/* ---------- compare ---------- */
function addToCompare() {
  if (!state.last) return;
  const label = `${state.last.letterName} (${state.last.programTitle})`;
  if (state.analyses.length >= 3) {
    banner('The compare view holds three letters. Remove one there first.');
    showView('compare');
    return;
  }
  banner('');
  state.analyses.push({ label, r: state.last });
  $('#cmp-count').textContent = state.analyses.length;
  showView('compare');
}

function renderCompare() {
  const body = $('#compare-body');
  const A = state.analyses;
  if (!A.length) { body.innerHTML = '<div class="empty">Nothing here yet. Analyze a letter and choose "Add to compare".</div>'; return; }
  const rows = [
    ['section', 'Price'],
    ['Tuition, fees, housing and food', (r) => r.summary.directCost, 'low'],
    ['Cost lines missing from the letter', (r) => missingCosts(r), null, (v) => (v.length ? listJoin(v) : 'none')],
    ['Full cost of attendance', (r) => r.summary.coa, 'low'],
    ['Free money (grants and scholarships)', (r) => r.summary.giftAid, 'high'],
    ['True net price per year', (r) => r.summary.netPrice, 'low'],
    ['Work-study offered (earned, not on the bill)', (r) => r.summary.workStudy, null],
    ['What the letter implies you owe', (r) => r.letterImplied, null],
    ['Cash gap per year', (r) => r.summary.cashGap, 'low'],
    ['section', 'Borrowing'],
    ['Federal loans per year (sub + unsub)', (r) => r.summary.loans.sub + r.summary.loans.unsub, 'low'],
    ['Parent PLUS per year', (r) => r.summary.loans.parentPlus, 'low'],
    ['Debt when repayment starts', (r) => r.balance, 'low'],
    ['section', 'Repayment (first-year payment, median outcome)'],
    ['Monthly payment, standard plan', (r) => r.stdMonthly, 'low'],
    ['Monthly payment, RAP', (r) => r.rapMonthly, 'low'],
    ['Share over 10% of income, standard plan', (r) => r.shareStd, 'low', pct],
    ['Share over 10% of income, RAP', (r) => r.shareRap, 'low', pct],
    ['Warnings', (r) => (r.summary.warnings || []).length, 'low', (v) => String(v)],
  ];
  const head = `<tr><th></th>${A.map((a, i) => `<th><span class="cmp-name">${esc(a.r.letterName)}</span><span class="muted small cmp-sub">${esc(a.r.programTitle)}<br>${esc(a.r.college.name)}</span><button class="ghost" type="button" data-rm="${i}">Remove</button></th>`).join('')}</tr>`;
  let inPrice = false;
  const trs = rows.map((row) => {
    if (row[0] === 'section') inPrice = row[1] === 'Price';
    if (row[0] === 'section') return `<tr class="section"><td colspan="${A.length + 1}">${row[1]}</td></tr>`;
    const [label, get, best, fmt = usd] = row;
    const vals = A.map((a) => get(a.r));
    let bis = [];
    const incomplete = A.some((a) => missingCosts(a.r).length);
    if (best && A.length > 1 && !(inPrice && incomplete)) {
      const target = best === 'low' ? Math.min(...vals) : Math.max(...vals);
      if (vals.some((v) => v !== target)) bis = vals.map((v, i) => (v === target ? i : -1)).filter((i) => i >= 0);
    }
    return `<tr><td>${label}</td>${vals.map((v, i) => `<td class="${bis.includes(i) ? 'best' : ''}">${fmt(v)}</td>`).join('')}</tr>`;
  }).join('');
  body.innerHTML = `${A.some((x) => missingCosts(x.r).length) ? '<p class="callout">At least one letter leaves out cost lines, so the price rows are not ranked. A letter that lists fewer costs looks cheaper than it is. Add the missing costs in step 2 and analyze it again to compare fairly.</p>' : ''}<div class="tablewrap"><table class="cmp"><thead>${head}</thead><tbody>${trs}</tbody></table></div><p class="muted small">Green marks the lowest borrowing, payment or share over 10% (or the most free money) when one letter clearly leads.</p>`;
  $$('[data-rm]', body).forEach((b) => b.addEventListener('click', () => {
    state.analyses.splice(Number(b.dataset.rm), 1);
    $('#cmp-count').textContent = state.analyses.length;
    banner('');
    renderCompare();
  }));
}

boot();
