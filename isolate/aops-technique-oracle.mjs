// AoPS upper-bound analysis: if the query's technique (the `reasoning` label)
// were known, what does BM25 + phrase lookup on THAT technique achieve over the
// competition-math subset? Labels are used here only for analysis (leakage-free
// method would need a classifier).
import fs from 'node:fs';
import {tokens, metrics} from '../bright.js';

const readJsonl = f => fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const ex = readJsonl('data/aops-examples.jsonl');
const docs = readJsonl('data/aops-documents.jsonl').filter(d => /^(aops_|math_train|math_test)/.test(String(d.id)));
const N = docs.length;
const ids = docs.map(d => String(d.id));
const byId = new Map(docs.map(d => [String(d.id), d]));

const norm = s => s.toLowerCase().replace(/\s+/g, ' ');
const labelTerms = l => [...new Set(tokens(l))];
const labelPhrase = l => norm(l).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const docTokens = docs.map(d => tokens(d.content));
const docLen = docTokens.map(t => t.length);
const avg = docLen.reduce((a, b) => a + b, 0) / N;
const K1 = 1.2, B = 0.75;
const labels = [...new Set(ex.map(e => e.reasoning))];
const vocab = [...new Set(labels.flatMap(labelTerms))];
const vset = new Set(vocab);
const post = new Map(vocab.map(t => [t, []]));
for (let i = 0; i < N; i++) {
  const m = new Map();
  for (const t of docTokens[i]) if (vset.has(t)) m.set(t, (m.get(t) || 0) + 1);
  for (const [t, f] of m) post.get(t).push(i, f);
}
const normContent = docs.map(d => norm(d.content));
const phraseDocs = new Map();
for (const l of labels) {
  const ph = labelPhrase(l);
  const set = new Set();
  for (let i = 0; i < N; i++) if (normContent[i].includes(ph)) set.add(i);
  phraseDocs.set(l, set);
}

const KS = [10, 20, 50, 100];
const stats = {bm25Label: Object.fromEntries(KS.map(k => ['top' + k, 0])), phraseMatch: Object.fromEntries(KS.map(k => ['top' + k, 0]))};
let ndcgBm25 = 0, ndcgPhrase = 0;
const rows = [];
for (const e of ex) {
  const terms = labelTerms(e.reasoning);
  const excluded = new Set((e.excluded_ids || []).map(String));
  const gold = new Set(e.gold_ids.map(String));
  const sc = new Map();
  for (const t of terms) {
    const p = post.get(t) || [];
    if (!p.length) continue;
    const w = Math.log(1 + (N - p.length / 2 + 0.5) / (p.length / 2 + 0.5));
    for (let j = 0; j < p.length; j += 2) {
      const i = p[j], f = p[j + 1];
      sc.set(i, (sc.get(i) || 0) + w * f * (K1 + 1) / (f + K1 * (1 - B + B * docLen[i] / avg)));
    }
  }
  const rank = m => [...m].filter(([i]) => !excluded.has(ids[i])).sort((a, b) => b[1] - a[1] || (ids[a[0]] < ids[b[0]] ? -1 : 1)).map(([i]) => ({id: ids[i]}));
  const r1 = rank(sc);
  const first1 = r1.findIndex(r => gold.has(r.id)) + 1;
  const nd1 = metrics(r1, [...gold]).ndcg10;
  ndcgBm25 += nd1;
  const ph = phraseDocs.get(e.reasoning);
  const idxOf = new Map(ids.map((id, i) => [id, i]));
  const r2 = r1.filter(r => ph.has(idxOf.get(r.id)));
  const first2 = r2.findIndex(r => gold.has(r.id)) + 1;
  const nd2 = metrics(r2, [...gold]).ndcg10;
  ndcgPhrase += nd2;
  stats.bm25Label['top' + 10] += first1 && first1 <= 10 ? 1 : 0;
  stats.bm25Label['top' + 20] += first1 && first1 <= 20 ? 1 : 0;
  stats.bm25Label['top' + 50] += first1 && first1 <= 50 ? 1 : 0;
  stats.bm25Label['top' + 100] += first1 && first1 <= 100 ? 1 : 0;
  stats.phraseMatch['top' + 10] += first2 && first2 <= 10 ? 1 : 0;
  stats.phraseMatch['top' + 20] += first2 && first2 <= 20 ? 1 : 0;
  stats.phraseMatch['top' + 50] += first2 && first2 <= 50 ? 1 : 0;
  stats.phraseMatch['top' + 100] += first2 && first2 <= 100 ? 1 : 0;
  rows.push({id: e.id, label: e.reasoning, gold: gold.size, bm25First: first1 || null, bm25Ndcg: +nd1.toFixed(3), phraseFirst: first2 || null, phraseNdcg: +nd2.toFixed(3), phrasePool: ph.size});
}
console.log('queries', ex.length, 'math subset N', N);
console.log('label-term BM25 (oracle technique): first-gold within top-K', JSON.stringify(stats.bm25Label), 'mean ndcg10', (ndcgBm25 / ex.length).toFixed(4));
console.log('label-phrase match (oracle technique): first-gold within top-K', JSON.stringify(stats.phraseMatch), 'mean ndcg10', (ndcgPhrase / ex.length).toFixed(4));
console.log('\nworst 25 by label-term ndcg:');
for (const r of [...rows].sort((a, b) => a.bm25Ndcg - b.bm25Ndcg).slice(0, 25)) console.log(r.id.slice(0, 46).padEnd(48), r.label.padEnd(34), 'golds', r.gold, 'bm25First', r.bm25First, 'ndcg', r.bm25Ndcg, 'phraseFirst', r.phraseFirst, 'phrasePool', r.phrasePool);
fs.writeFileSync('isolate/aops-technique-oracle.json', JSON.stringify(rows, null, 2));
