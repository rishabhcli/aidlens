// Rule-based award letter extractor. Pure ES module, no dependencies.
// parseLetterText(text) -> { school, costs, items, confidence, notes }
// Deliberately conservative: it only reads lines that carry a dollar amount,
// skips totals and balances, and reports a confidence so the UI can ask the
// student to confirm.

const COST_KEYS = ['tuition', 'fees', 'housing', 'food', 'books', 'transport', 'personal', 'other'];

const COST_RULES = [
  ['tuition', /\btuition\b/i],
  ['fees', /\bfees?\b/i],
  ['housing', /\b(housing|room|dorm|residence|rent|lodging)\b/i],
  ['food', /\b(food|meal|meals|dining|board)\b/i],
  ['books', /\b(books?|supplies|course materials)\b/i],
  ['transport', /\b(transport\w*|travel|commut\w*)\b/i],
  ['personal', /\b(personal|miscellaneous|misc)\b/i],
];

const SKIP_LABEL = /\b(total|subtotal|net cost|net price|balance|remaining|amount due|you owe|due|deposit|difference|out[- ]of[- ]pocket|gap|shortfall|after aid)\b/i;
const COST_HEADER = /(cost of attendance|estimated (annual )?costs?|billed charges|direct costs?|your costs|charges|expenses|estimated bill|budget)/i;
const AWARD_HEADER = /(your award|financial aid award|aid offered|aid offer|award summary|your aid|aid package|awards?\b|financial aid)/i;

const AID_WORDS = /\b(grant|scholarship|award|loan|plus|work[- ]?study|waiver|stipend|fellowship|pell|seog|subsidized|unsubsidized|aid)\b/i;

const MONEY = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?/g;

function periodFrom(s) {
  if (/\b(per|each|a|\/)\s*semester\b|\/\s*sem\b|\bsemester\b/i.test(s)) return 'semester';
  if (/\b(per|each|a)\s*(quarter|term)\b|\/\s*qtr\b|\bquarter\b/i.test(s)) return 'quarter';
  if (/\b(4[- ]year|four[- ]year|total over|over four years|total for 4)\b/i.test(s)) return 'total4yr';
  if (/\b(per|each|a)\s*year\b|\/\s*yr\b|\bannual(ly)?\b|\bper academic year\b/i.test(s)) return 'year';
  return null;
}

function cleanLabel(raw) {
  return raw
    .replace(/[.\u2026_\-\u2013\u2014]{2,}/g, ' ')
    .replace(/\s*[:|]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s*\-\u2022\d.)]+(?=[A-Za-z(])/, '')
    .trim();
}

function guessSchool(lines) {
  for (const l of lines) {
    const m = l.match(/^\s*(?:school|institution|college|university)\s*:\s*(.+)$/i);
    if (m) return titleCase(m[1].trim());
  }
  for (const l of lines.slice(0, 15)) {
    const t = l.trim();
    if (!t || /synthetic sample/i.test(t) || /dear\b/i.test(t)) continue;
    if (/\b(university|college|institute|school of|academy|polytechnic)\b/i.test(t) && t.length < 80 && !MONEY.test(t)) {
      MONEY.lastIndex = 0;
      const first = t.split(/\s*[|\u2013\u2014]\s*/)[0];
      return titleCase(first.replace(/[,.]$/, ''));
    }
    MONEY.lastIndex = 0;
  }
  const m = lines.join('\n').match(/(?:University|College|Institute) of [A-Z][A-Za-z&' ]{2,40}|[A-Z][A-Za-z&']+(?: [A-Z][A-Za-z&']+){0,3} (?:University|College|Institute)/);
  return m ? m[0].trim() : '';
}

function titleCase(s) {
  if (s !== s.toUpperCase()) return s;
  const small = new Set(['of', 'the', 'and', 'at', 'for']);
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function costKeyFor(label) {
  for (const [k, re] of COST_RULES) if (re.test(label)) return k;
  return null;
}

export function parseLetterText(text) {
  const src = String(text || '').replace(/\r/g, '');
  const lines = src.split('\n');
  const costs = {};
  const items = [];
  const notes = [];
  let mode = 'unknown';
  let sectionPeriod = null;
  let unsure = 0;
  let sure = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    MONEY.lastIndex = 0;
    const matches = [...line.matchAll(MONEY)];

    if (matches.length === 0) {
      // Possible section header (short line, no amounts).
      if (line.length <= 90) {
        const isCost = COST_HEADER.test(line);
        const isAward = AWARD_HEADER.test(line) && !/costs?\b/i.test(line);
        if (isAward && !isCost) {
          mode = 'award';
          sectionPeriod = periodFrom(line);
        } else if (isCost) {
          mode = 'cost';
          sectionPeriod = periodFrom(line);
        }
      }
      // A prose line can also set the period for the award block.
      if (mode === 'award' && /per semester|each semester/i.test(line) && /award|amounts?/i.test(line)) sectionPeriod = 'semester';
      continue;
    }

    // Header lines that also hold an amount in parentheses are rare; treat the first amount only.
    const m = matches[0];
    const before = line.slice(0, m.index);
    const after = line.slice(m.index + m[0].length);
    let label = cleanLabel(before);
    if (!label || label.length < 3) label = cleanLabel(after);
    if (!label) continue;
    if (label.length > 70) continue; // prose sentence, not a line item
    if (SKIP_LABEL.test(label)) continue;

    const amount = Number(m[1].replace(/,/g, '')) + (m[2] ? Number(m[2]) / 100 : 0);
    if (!(amount > 0)) continue;
    const linePeriod = periodFrom(after) || periodFrom(label);

    const key = costKeyFor(label);
    const looksAid = AID_WORDS.test(label);
    let asCost;
    if (mode === 'cost') asCost = !looksAid || !!key;
    else if (mode === 'award') asCost = false;
    else asCost = !!key && !looksAid;
    if (mode === 'cost' && looksAid && !key) asCost = false;

    if (asCost) {
      const k = key || 'other';
      let annual = amount;
      const p = linePeriod || sectionPeriod || 'year';
      if (p === 'semester') annual = amount * 2;
      else if (p === 'quarter') annual = amount * 3;
      costs[k] = (costs[k] || 0) + annual;
      sure += key ? 1 : 0;
      unsure += key ? 0 : 1;
    } else {
      const period = linePeriod || sectionPeriod || 'year';
      items.push({ label, amount, period });
      if (looksAid) sure += 1;
      else {
        unsure += 1;
        notes.push(`Not sure what "${label}" is.`);
      }
    }
  }

  const school = guessSchool(lines);
  const hasCosts = Object.keys(costs).length > 0;
  let confidence = 0;
  if (items.length) confidence = 0.55;
  if (items.length && hasCosts) confidence += 0.15;
  if (school) confidence += 0.05;
  const total = sure + unsure;
  if (total) confidence += 0.2 * (sure / total);
  confidence = Math.max(0, Math.min(0.9, Number(confidence.toFixed(2))));
  if (!items.length) notes.push('No award lines found.');
  if (!hasCosts) notes.push('No cost of attendance lines found.');

  for (const k of Object.keys(costs)) if (!COST_KEYS.includes(k)) delete costs[k];
  return { school, costs, items, confidence, notes };
}

export const COST_FIELDS = COST_KEYS;
