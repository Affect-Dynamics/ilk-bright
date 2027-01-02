// Deterministic full-corpus scan (no model calls) for the 18 earth_science
// queries whose gold never entered the 200-doc lexical pool in full-es.
// Single pass over all 121k docs: records tf of every query term in content
// and presence in the title, so we can compute exact BM25 / coverage variants
// over the whole corpus and check where gold lands (top-20? top-100?).
import fs from 'node:fs';
import * as b from '../bright.js';
import * as c from '../capabilities.js';

const readJsonl = f => fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const docs = readJsonl('data/earth_science-documents.jsonl');
const exs = readJsonl('data/earth_science-examples.jsonl');
const report = JSON.parse(fs.readFileSync('isolate/full-es/earth_science-isolation-report.json', 'utf8'));
const allMode = process.argv.includes('--all');
const targets = allMode ? report.results : report.results.filter(x => x.arms.lexical.metrics.recall100 === 0);

const stem = t => {
  if (t.length <= 3 || /^\d+$/.test(t)) return t;
  if (/ies$/.test(t)) return t.slice(0, -3) + 'y';
  if (/sses$/.test(t)) return t.slice(0, -2);
  if (/s$/.test(t) && !/ss$/.test(t)) return t.slice(0, -1);
  if (/ing$/.test(t) && t.length > 5) return t.slice(0, -3);
  if (/ed$/.test(t) && t.length > 4) return t.slice(0, -2);
  return t;
};
const titleRaw = id => b.tokens(String(id).replace(/\.[^./\\]+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2')
  .replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2').replace(/[_/.\-%#()]+/g, ' '));

const queries = targets.map(x => {
  const e = exs.find(e => String(e.id) === String(x.id));
  const raw = [...new Set(c.codeTokens(e.query))];
  const st = [...new Set(c.codeTokens(e.query).map(stem))];
  return {id: String(x.id), query: e.query, gold: new Set(x.gold.map(String)), excluded: new Set((e.excluded_ids || []).map(String)), pool: new Set((x.arms.lexical.candidateIds || []).map(String)), raw, stem: st};
});
const rawTerms = [...new Set(queries.flatMap(q => q.raw))];
const stemTerms = [...new Set(queries.flatMap(q => q.stem))];
const rawId = new Map(rawTerms.map((t, i) => [t, i]));
const stemId = new Map(stemTerms.map((t, i) => [t, i]));
console.log('queries', queries.length, 'raw terms', rawTerms.length, 'stem terms', stemTerms.length);

// postings: termId -> flat [doc, tf, doc, tf, ...]
const rawPost = rawTerms.map(() => []);
const stemPost = stemTerms.map(() => []);
const titlePost = stemTerms.map(() => []); // doc indices only
const docLen = new Uint32Array(docs.length);
let totalLen = 0;

for (let i = 0; i < docs.length; i++) {
  const toks = c.codeTokens(docs[i].content);
  docLen[i] = toks.length; totalLen += toks.length;
  if (!toks.length) continue;
  const cr = new Map(), cs = new Map();
  for (const t of toks) {
    const ri = rawId.get(t); if (ri !== undefined) cr.set(ri, (cr.get(ri) || 0) + 1);
    const si = stemId.get(stem(t)); if (si !== undefined) cs.set(si, (cs.get(si) || 0) + 1);
  }
  for (const [k, f] of cr) rawPost[k].push(i, f);
  for (const [k, f] of cs) stemPost[k].push(i, f);
  for (const t of new Set(titleRaw(docs[i].id).map(stem))) {
    const si = stemId.get(t); if (si !== undefined) titlePost[si].push(i);
  }
  if (i % 30000 === 0) console.log('scanned', i);
}
console.log('scan done; avg doc tokens', (totalLen / docs.length).toFixed(1));

// --- scoring ----------------------------------------------------------------
const N = docs.length, avg = totalLen / N, K1 = 1.2, B = 0.75;
const ids = docs.map(d => String(d.id));
const idf = df => Math.log(1 + (N - df + 0.5) / (df + 0.5));
const idAt = new Map(ids.map((id, i) => [id, i]));

function bm25Map(post, terms, idOf, b = B) {
  const out = new Map();
  for (const t of terms) {
    const k = idOf.get(t); if (k === undefined) continue;
    const p = post[k], w = idf(p.length / 2);
    for (let j = 0; j < p.length; j += 2) {
      const d = p[j], f = p[j + 1];
      out.set(d, (out.get(d) || 0) + w * f * (K1 + 1) / (f + K1 * (1 - b + b * docLen[d] / avg)));
    }
  }
  return out;
}
// distinct-term coverage: postings are flat [doc, tf, ...] pairs
function coverMap(post, terms, idOf, pow = 1, rareTop = 0) {
  const out = new Map();
  const infos = [];
  for (const t of terms) {
    const k = idOf.get(t); if (k === undefined) continue;
    const p = post[k];
    infos.push({p, w: idf(p.length / 2)});
  }
  const use = rareTop > 0 ? [...infos].sort((a, z) => z.w - a.w).slice(0, rareTop) : infos;
  for (const {p, w} of use) {
    const s = pow === 1 ? w : w ** pow;
    for (let j = 0; j < p.length; j += 2) out.set(p[j], (out.get(p[j]) || 0) + s);
  }
  return out;
}
function titleMap(post, terms) {
  const out = new Map();
  for (const t of terms) {
    const k = stemId.get(t); if (k === undefined) continue;
    const p = post[k], w = idf(p.length);
    for (const d of p) out.set(d, (out.get(d) || 0) + w);
  }
  return out;
}
const maxOf = m => [...m.values()].reduce((a, x) => Math.max(a, x), 0) || 1;

function sortedIds(scores, q) {
  return [...scores].filter(([d]) => !q.excluded.has(ids[d])).sort((a, z) => z[1] - a[1] || a[0] - z[0]).map(([d]) => d);
}
function rankOfGold(scores, q) {
  const rows = sortedIds(scores, q);
  for (let i = 0; i < rows.length; i++) if (q.gold.has(ids[rows[i]])) return i + 1;
  return null;
}

const KS = [20, 50, 100, 200, 500, 1000];
const WS = [0.25, 0.5, 0.75, 1, 1.25, 1.5];
const variants = ['content_bm25_raw', 'content_bm25_stem', 'content_bm25_b0', 'content_cover', 'content_cover_idf2', 'content_cover_rare3', 'content_cover_rare6', 'title_cover', 'cover_title_w1', 'cover_title_w2', 'cover_idf2_title_w2', 'bm25_title_w1', 'rrf_bm25_title', ...WS.map(w => 'cw_' + w)];
const per = {};
const counts = Object.fromEntries(variants.map(v => [v, Object.fromEntries(KS.map(k => ['top' + k, 0]))]));

for (const q of queries) {
  const bm25Raw = bm25Map(rawPost, q.raw, rawId);
  const bm25Stem = bm25Map(stemPost, q.stem, stemId);
  const bm25B0 = bm25Map(stemPost, q.stem, stemId, 0);
  const cover = coverMap(stemPost, q.stem, stemId);
  const coverIdf2 = coverMap(stemPost, q.stem, stemId, 2);
  const coverRare3 = coverMap(stemPost, q.stem, stemId, 1, 3);
  const coverRare6 = coverMap(stemPost, q.stem, stemId, 1, 6);
  const titleCov = titleMap(titlePost, q.stem);
  const maxTitle = maxOf(titleCov);

  const combine = (base, w) => {
    const baseMax = maxOf(base), out = new Map();
    for (const [d, s] of base) out.set(d, s / baseMax + w * (titleCov.get(d) || 0) / maxTitle);
    for (const [d, s] of titleCov) if (!out.has(d)) out.set(d, w * s / maxTitle);
    return out;
  };
  // RRF between bm25_stem and title_cover rank orders
  const order = m => [...m].sort((a, z) => z[1] - a[1] || a[0] - z[0]).map(([d]) => d);
  const rrfScores = new Map();
  const rr = new Map(order(bm25Stem).map((d, i) => [d, 1 / (60 + i + 1)]));
  const tr = new Map(order(titleCov).map((d, i) => [d, 1 / (60 + i + 1)]));
  for (const d of new Set([...rr.keys(), ...tr.keys()])) rrfScores.set(d, (rr.get(d) || 0) + (tr.get(d) || 0));

  const scored = {
    content_bm25_raw: bm25Raw,
    content_bm25_stem: bm25Stem,
    content_bm25_b0: bm25B0,
    content_cover: cover,
    content_cover_idf2: coverIdf2,
    content_cover_rare3: coverRare3,
    content_cover_rare6: coverRare6,
    title_cover: titleCov,
    cover_title_w1: combine(cover, 1),
    cover_title_w2: combine(cover, 2),
    cover_idf2_title_w2: combine(coverIdf2, 2),
    bm25_title_w1: combine(bm25Stem, 1),
    rrf_bm25_title: rrfScores,
    ...Object.fromEntries(WS.map(w => ['cw_' + w, combine(cover, w)]))
  };
  const row = {gold: q.gold.size};
  for (const v of variants) {
    row[v] = rankOfGold(scored[v], q);
    for (const k of KS) if (row[v] !== null && row[v] <= k) counts[v]['top' + k]++;
  }
  per[q.id] = row;
  // channel utility: golds the deterministic list adds on top of the current 200-doc pool
  const det = sortedIds(scored['cw_0.5'], q);
  const detTopK = k => det.slice(0, k).map(d => ids[d]);
  const count = list => list.filter(id => q.gold.has(id)).length;
  const poolGold = [...q.pool].filter(id => q.gold.has(id));
  row.poolGold = poolGold.length;
  row.det20Gold = count(detTopK(20));
  row.det100Gold = count(detTopK(100));
  row.union100Gold = count([...new Set([...detTopK(100), ...q.pool])]);
  row.union50Gold = count([...new Set([...detTopK(50), ...q.pool])]);
  row.detRanks = det.slice(0, 200).filter(d => q.gold.has(ids[d])).map(d => det.indexOf(d) + 1).slice(0, 5);
  if (!allMode) console.log('query', q.id, 'golds', q.gold.size, 'poolGold', row.poolGold, 'det20', row.det20Gold, 'det100', row.det100Gold, 'union100', row.union100Gold);
}
console.log('\n=== queries with gold in top-K ===');
for (const v of variants) console.log(v.padEnd(22), KS.map(k => `@${k}:${counts[v]['top' + k]}`).join(' '));
const R = Object.values(per);
const sum = (f) => R.reduce((s, r) => s + f(r), 0);
console.log('\nqueries', R.length, 'total golds', sum(r => r.gold));
console.log('poolGold', sum(r => r.poolGold), 'det20Gold', sum(r => r.det20Gold), 'det100Gold', sum(r => r.det100Gold), 'union100Gold', sum(r => r.union100Gold), 'union50Gold', sum(r => r.union50Gold));
console.log('queries with any gold: pool', R.filter(r => r.poolGold > 0).length, 'det20', R.filter(r => r.det20Gold > 0).length, 'det100', R.filter(r => r.det100Gold > 0).length, 'union100', R.filter(r => r.union100Gold > 0).length);
fs.writeFileSync(`isolate/deterministic-fullscan${allMode ? '-all' : ''}.json`, JSON.stringify({counts, per}, null, 2));
