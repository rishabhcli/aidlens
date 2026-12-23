// LLM extraction of an award letter into the shared shape, with validation and
// a rule-based fallback. Works in browsers and Node 20+ (uses global fetch).
// The API key is passed in by the caller (typed by the user, kept in
// sessionStorage by the UI). It is never stored or logged here.
import { parseLetterText } from '../engine/parse.js';

export const DEFAULT_ENDPOINT = 'https://api.asi1.ai/v1/chat/completions';
export const DEFAULT_MODEL = 'asi1-mini';

const PERIODS = ['year', 'semester', 'quarter', 'total4yr'];
const COST_KEYS = ['tuition', 'fees', 'housing', 'food', 'books', 'transport', 'personal', 'other'];
const KINDS = ['grant', 'scholarship', 'work_study', 'loan_sub', 'loan_unsub', 'loan_parent_plus', 'loan_private', 'unknown'];

export const SYSTEM_PROMPT = `You extract data from a US college financial aid award letter. Reply with ONE JSON object and nothing else (no markdown, no commentary).
Schema:
{"school": string, "costs": {"tuition": number, "fees": number, "housing": number, "food": number, "books": number, "transport": number, "personal": number, "other": number}, "items": [{"label": string, "amount": number, "period": "year"|"semester"|"quarter"|"total4yr", "kind": "grant"|"scholarship"|"work_study"|"loan_sub"|"loan_unsub"|"loan_parent_plus"|"loan_private"|"unknown"}]}
Rules:
- "costs" are the school's estimated cost lines, as ANNUAL dollar amounts. Include only lines the letter actually shows; omit the rest. If the letter shows semester costs, multiply to a full year.
- "items" are the individual aid lines the letter offers (scholarships, grants, work-study, every kind of loan). Copy each label as written. Do not include totals, subtotals, balances, net cost, or payment-due lines.
- "period" is the period the amount covers as printed in the letter (a per-semester amount stays "semester" with the per-semester number).
- "kind": grant = need-based or government gift aid (Pell, SEOG, state grants, institutional need grants); scholarship = merit or other gift aid; work_study = Federal Work-Study; loan_sub = Direct Subsidized; loan_unsub = Direct Unsubsidized; loan_parent_plus = Parent PLUS; loan_private = private or alternative loan; unknown if unclear. A Parent PLUS loan is a loan even if listed under "award".
- Amounts are plain numbers in US dollars with no symbols. Never invent a line that is not in the letter.`;

function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[$,\s]/g, ''));
    return n;
  }
  return NaN;
}

function stripToJson(s) {
  let t = String(s || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no JSON object in reply');
  return JSON.parse(t.slice(a, b + 1));
}

// Returns a clean {school, costs, items} or throws with a reason.
export function validateExtraction(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('reply is not an object');
  const school = typeof obj.school === 'string' ? obj.school.trim().slice(0, 120) : '';
  const costs = {};
  if (obj.costs && typeof obj.costs === 'object') {
    for (const [k, v] of Object.entries(obj.costs)) {
      if (!COST_KEYS.includes(k)) continue;
      const n = num(v);
      if (v === null || v === undefined || v === '') continue;
      if (!Number.isFinite(n) || n < 0 || n > 1e6) throw new Error(`bad cost amount for ${k}`);
      if (n > 0) costs[k] = n;
    }
  }
  if (!Array.isArray(obj.items)) throw new Error('items is not a list');
  const items = [];
  for (const it of obj.items) {
    if (!it || typeof it !== 'object') throw new Error('bad item');
    const label = typeof it.label === 'string' ? it.label.trim().slice(0, 120) : '';
    const amount = num(it.amount);
    if (!label) throw new Error('item without label');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e6) throw new Error(`bad amount for ${label}`);
    const period = PERIODS.includes(it.period) ? it.period : 'year';
    const out = { label, amount, period };
    if (KINDS.includes(it.kind)) out.llmKind = it.kind;
    items.push(out);
  }
  if (!items.length) throw new Error('no items found');
  return { school, costs, items };
}

// Cross-check the model against the letter text: every amount it returns must
// appear in the text (as a number), or it was made up or mis-scaled.
function amountsAppearInText(result, text) {
  const nums = new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) || []).map((s) => Number(s.replace(/,/g, ''))));
  const bad = [];
  for (const it of result.items) if (!nums.has(it.amount)) bad.push(it.label);
  return bad;
}

export async function extractWithLLM(text, opts = {}) {
  const endpoint = opts.endpoint || DEFAULT_ENDPOINT;
  const model = opts.model || DEFAULT_MODEL;
  const apiKey = opts.apiKey;
  const fallback = (reason) => ({ ...parseLetterText(text), path: 'rules', model: null, fallbackReason: reason });
  if (!apiKey) return fallback('no API key');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 40000);
  try {
    const res = await (opts.fetch || fetch)(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: String(text).slice(0, 12000) },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('empty reply');
    const clean = validateExtraction(stripToJson(content));
    const unseen = amountsAppearInText(clean, text);
    if (unseen.length) throw new Error(`amount not found in letter: ${unseen[0]}`);
    // Confidence: the model's output passed schema and number checks.
    const confidence = Math.min(0.95, 0.8 + (Object.keys(clean.costs).length ? 0.1 : 0) + (clean.school ? 0.05 : 0));
    return { ...clean, confidence, path: 'llm', model, endpoint: new URL(endpoint).host };
  } catch (e) {
    const reason = e?.name === 'AbortError' ? 'timed out' : String(e?.message || e).slice(0, 120);
    return fallback(reason);
  } finally {
    clearTimeout(timer);
  }
}
