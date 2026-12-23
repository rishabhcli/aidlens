// Runs the LLM extractor over the three synthetic samples and writes
// samples/letter-*.llm.json so the hosted demo can show real model output
// without a key. Needs ASI1_API_KEY in the environment (never printed).
//   set -a; . ~/.snowbank/secrets.env; set +a; node scripts/extract_samples.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { extractWithLLM, DEFAULT_ENDPOINT, DEFAULT_MODEL } from '../web/extract.js';

const apiKey = process.env.ASI1_API_KEY;
if (!apiKey) {
  console.error('ASI1_API_KEY is not set');
  process.exit(1);
}
const model = process.env.ASI1_MODEL || DEFAULT_MODEL;
const endpoint = process.env.ASI1_ENDPOINT || DEFAULT_ENDPOINT;
const date = new Date().toLocaleDateString("en-CA");
let failed = 0;

for (const id of ['a', 'b', 'c']) {
  const text = readFileSync(new URL(`../samples/letter-${id}.txt`, import.meta.url), 'utf8');
  const r = await extractWithLLM(text, { apiKey, model, endpoint });
  if (r.path !== 'llm') {
    console.error(`letter-${id}: LLM path failed (${r.fallbackReason}); not written`);
    failed++;
    continue;
  }
  const { school, costs, items, confidence } = r;
  const out = { source: 'llm', model, endpoint: new URL(endpoint).host, date, school, costs, items, confidence };
  writeFileSync(new URL(`../samples/letter-${id}.llm.json`, import.meta.url), JSON.stringify(out, null, 2) + '\n');
  console.log(`letter-${id}: ${items.length} items, ${Object.keys(costs).length} cost lines, model ${model}`);
}
process.exit(failed ? 2 : 0);
