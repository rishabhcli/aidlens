// Data loaders. Browser: fetch JSON relative to ../data/. Node: read from disk (node:fs is imported lazily).
const DATA_BASE = new URL('../data/', import.meta.url);
const IS_NODE = typeof window === 'undefined' && typeof process !== 'undefined' && !!(process.versions && process.versions.node);
const cache = new Map();

async function readJson(rel) {
  if (cache.has(rel)) return cache.get(rel);
  const p = (async () => {
    if (IS_NODE) {
      const fs = await import('node:fs/promises');
      const { fileURLToPath } = await import('node:url');
      return JSON.parse(await fs.readFile(fileURLToPath(new URL(rel, DATA_BASE)), 'utf8'));
    }
    const res = await fetch(new URL(rel, DATA_BASE));
    if (!res.ok) throw new Error(`AidLens: could not load data/${rel} (${res.status})`);
    return res.json();
  })();
  cache.set(rel, p);
  try { return await p; } catch (e) { cache.delete(rel); throw e; }
}

export const loadRates = () => readJson('rates.json');
export const loadRap = () => readJson('rap.json');
export const loadDispersion = () => readJson('earnings_dispersion.json');
export const loadSchools = async () => (await readJson('schools.json')).schools;

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Common abbreviations people type. Each expands to a phrase that must appear in the institution name.
const ALIASES = {
  uiuc: 'university of illinois urbana', mit: 'massachusetts institute of technology', ucla: 'university of california los angeles',
  ucb: 'university of california berkeley', cal: 'university of california berkeley', ucsd: 'university of california san diego',
  uci: 'university of california irvine', ucsb: 'university of california santa barbara', ucd: 'university of california davis',
  nyu: 'new york university', usc: 'university of southern california', cmu: 'carnegie mellon university',
  gt: 'georgia institute of technology', gatech: 'georgia institute of technology', umich: 'university of michigan',
  psu: 'pennsylvania state university', asu: 'arizona state university', osu: 'ohio state university', bu: 'boston university',
  bc: 'boston college', vt: 'virginia polytechnic', uw: 'university of washington', utk: 'university of tennessee',
  ut: 'university of texas', tamu: 'texas a and m university', unc: 'university of north carolina', uva: 'university of virginia',
  ucsc: 'university of california santa cruz', sjsu: 'san jose state university', sdsu: 'san diego state university',
  csuf: 'california state university fullerton', calpoly: 'california polytechnic state university',
};

let schoolIndex;
async function getIndex() {
  if (!schoolIndex) {
    const schools = await loadSchools();
    schoolIndex = schools.map((s) => ({ s, name: norm(s.name), words: norm(`${s.name} ${s.city} ${s.state}`).split(' ') }));
  }
  return schoolIndex;
}

/** searchSchools(query, limit) -> [{unitid, name, city, state}] best matches first. */
export async function searchSchools(query, limit = 10) {
  let q = norm(query);
  if (!q) return [];
  const alias = ALIASES[q.replace(/ /g, '')];
  const phrase = alias || q;
  const tokens = phrase.split(' ');
  const idx = await getIndex();
  const scored = [];
  for (const e of idx) {
    // every token must be a prefix of some word in "name city state"
    if (!tokens.every((t) => e.words.some((w) => w.startsWith(t)))) continue;
    let score = 0;
    if (e.name === phrase) score += 100;
    else if (e.name.startsWith(phrase)) score += 60;
    else if (e.name.includes(phrase)) score += 40;
    else score += 10;
    score -= e.name.length / 100; // prefer shorter, more specific names on ties
    scored.push([score, e.s]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name));
  return scored.slice(0, limit).map(([, s]) => ({ unitid: s.unitid, name: s.name, city: s.city, state: s.state }));
}

let shardCount;
/** getPrograms(unitid) -> [{cip4, title, credlev, earn1yr, earn4yr, debtMedian, n}] (bachelor's programs with earnings). */
export async function getPrograms(unitid) {
  const id = Number(unitid);
  if (!Number.isInteger(id)) return [];
  if (!shardCount) shardCount = (await readJson('schools.json')).shards || 32;
  const shard = await readJson(`fos/${String(id % shardCount).padStart(2, '0')}.json`);
  const rows = shard.programs[id] || [];
  return rows.map(({ cip4, title, credlev, earn1yr, earn4yr, debtMedian, n, completers }) => ({ cip4, title, credlev, earn1yr, earn4yr, debtMedian, n, completers }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
