// Fetch Drex technique probabilities for all 111 aops queries and save them.
// One discoverTechniques call per query (4 requests, ~3.7k tokens).
import fs from 'node:fs';
import * as b from '../bright.js';
import {discoverTechniques} from '../capabilities.js';
b.loadEnv();
const ex = fs.readFileSync('data/aops-examples.jsonl', 'utf8').trim().split(/\r?\n/).map(JSON.parse);
const outFile = 'isolate/aops-tech-probs.json';
const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {};
const jev = b.makeJev({});
const log = [];
let n = 0;
for (const e of ex) {
  const id = String(e.id);
  if (out[id]) continue;
  const probs = await discoverTechniques(e.query, jev, log);
  out[id] = probs;
  n++;
  if (n % 10 === 0) {
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
    console.log('done', Object.keys(out).length, '/', ex.length, 'tokens', log.reduce((s, x) => s + (x.usage?.input_tokens || 0), 0));
  }
}
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
console.log('complete', Object.keys(out).length, 'requests', log.length, 'tokens', log.reduce((s, x) => s + (x.usage?.input_tokens || 0), 0));
