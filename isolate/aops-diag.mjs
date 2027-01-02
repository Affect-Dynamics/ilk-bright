// AoPS diagnostic: BM25 rank of gold docs on the full 188k corpus vs
// restricted candidate pools (competition-math docs only / the 111 query ids).
// One pass over the corpus; exact BM25 (same formula as bright.rank).
import fs from 'node:fs';
import {codeTokens} from '../capabilities.js';

const readJsonl = f => fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const ex = readJsonl('data/aops-examples.jsonl');
const docs = readJsonl('data/aops-documents.jsonl');
const N = docs.length;
const ids = docs.map(d => String(d.id));
const qTokens = ex.map(e => [...new Set(codeTokens(e.query))]);
const union = [...new Set(qTokens.flat())];
const idOf = new Map(union.map((t, i) => [t, i]));
const post = union.map(() => []);
const len = new Float64Array(N);
let total = 0;
for (let i = 0; i < N; i++) {
  const ts = codeTokens(docs[i].content);
  len[i] = ts.length;
  total += ts.length;
  if (!ts.length) continue;
  const m = new Map();
  for (const t of ts) { const k = idOf.get(t); if (k !== undefined) m.set(k, (m.get(k) || 0) + 1); }
  for (const [k, f] of m) post[k].push(i, f);
  if (i % 40000 === 0) console.log('scanned', i);
}
const avg = total / N, K1 = 1.2, B = 0.75;
const idf = k => { const df = post[k].length / 2; return Math.log(1 + (N - df + 0.5) / (df + 0.5)); };

const isMath = docs.map(d => /^(aops_|math_train|math_test)/.test(String(d.id)));
const queryIds = new Set(ex.map(e => String(e.id)));
const isS = docs.map(d => queryIds.has(String(d.id)));
const mathCount = isMath.filter(Boolean).length;

const RANKS = [20, 50, 100, 200, 1000, 5000];
const summary = {full: {}, math: {}, s111: {}};
for (const k of RANKS) for (const s of Object.keys(summary)) summary[s]['top' + k] = 0;

function rankOfGold(sc, excluded, mask) {
  const rows = [];
  for (const [d, v] of sc) {
    if (excluded.has(ids[d])) continue;
    if (mask && !mask[d]) continue;
    rows.push([d, v]);
  }
  rows.sort((a, b) => b[1] - a[1] || (ids[a[0]] < ids[b[0]] ? -1 : 1));
  const gold = new Set();
  return rows;
}

const per = [];
for (let qi = 0; qi < ex.length; qi++) {
  const e = ex[qi];
  const sc = new Map();
  for (const t of qTokens[qi]) {
    const k = idOf.get(t); if (k === undefined) continue;
    const p = post[k]; if (!p.length) continue;
    const w = idf(k);
    for (let j = 0; j < p.length; j += 2) {
      const d = p[j], f = p[j + 1];
      sc.set(d, (sc.get(d) || 0) + w * f * (K1 + 1) / (f + K1 * (1 - B + B * len[d] / avg)));
    }
  }
  const excluded = new Set((e.excluded_ids || []).map(String));
  const gold = new Set(e.gold_ids.map(String));
  const row = {id: e.id, gold: gold.size};
  for (const [name, mask] of [['full', null], ['math', isMath], ['s111', isS]]) {
    const rows = rankOfGold(sc, excluded, mask);
    let first = null;
    const goldRanks = [];
    for (let i = 0; i < rows.length; i++) {
      const id = ids[rows[i][0]];
      if (gold.has(id)) { goldRanks.push(i + 1); if (first === null) first = i + 1; }
    }
    row[name] = first;
    row[name + '_goldRanks'] = goldRanks.slice(0, 8);
    for (const k of RANKS) if (first !== null && first <= k) summary[name]['top' + k]++;
  }
  per.push(row);
  if (qi % 20 === 0) console.log('query', qi, JSON.stringify(row));
}
console.log('\n=== queries with first gold in top-K (of ' + ex.length + '; full corpus N=' + N + ', math subset n=' + mathCount + ', S111 n=' + ex.length + ')');
for (const s of Object.keys(summary)) console.log(s.padEnd(6), RANKS.map(k => `@${k}:${summary[s]['top' + k]}`).join(' '));
console.log('\nper-query first-gold rank (full / math / s111):');
for (const r of per) console.log(String(r.id).slice(0, 52).padEnd(54), String(r.gold).padStart(2), String(r.full).padStart(7), String(r.math).padStart(6), String(r.s111).padStart(5), JSON.stringify(r.math_goldRanks));
fs.writeFileSync('isolate/aops-diag.json', JSON.stringify({summary, per}, null, 2));
