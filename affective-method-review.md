# Affective Method engineering review

Model: Qwen/Qwen4-35B-A3B
Generated: 2026-12-31T09:26:50.841Z

# Affective Method Review: Deterministic BRIGHT Retrieval

## Real Engineering Question

**Can deterministic, model-free retrieval strategies (lexical expansion, facet expansion, RRF fusion) improve candidate pool recall and ranking quality over plain BM25 on the BRIGHT benchmark, without runtime model calls or benchmark input modifications?**

---

## Evidence from Code and Results

### Observation 1: Capability channel is dead in offline mode

Every task reports `capabilityOnly: 0`, `capabilityRescue: 0`, and `fallback: queries × 100` for the capability arm. In offline mode, `probs` defaults to all-zeros, so `capabilityRank` filters `probs[id] >= .55` and selects zero capabilities. The capability arm is identical to `bm25_200` in every summary.

### Observation 2: Lexical expansion (codeTokens) is the strongest single contributor

Across all 12 tasks, the `lexical` arm adds the most gold documents over baseline:

| Task | bm25_100 recall | lexical recall | Δ |
|------|----------------|---------------|---|
| robotics | 0.355 | 0.542 | +0.187 |
| earth_science | 0.423 | 0.591 | +0.168 |
| pony | 0.242 | 0.379 | +0.137 |
| economics | 0.338 | 0.460 | +0.122 |

### Observation 3: Facets improve NDCG@10 but not always recall

`facets` consistently achieves higher NDCG@10 than `lexical` on most tasks (e.g., pony: 0.099 vs 0.052; earth_science: 0.146 vs 0.132), suggesting better *ranking* of already-retrieved gold docs, even when recall is comparable.

### Observation 4: RRF arms are stubs in offline mode

In `isolate.js`, `lexical_rrf` and `lexical_rrf_2x` are assigned `pools.lexical` directly (not actual RRF fusion). The `rrf()` and `weightedRrf()` functions exist but are only invoked in the `offline` branch of the `ranked` computation inside `runQuery`, not in pool generation. This means the reported metrics for these arms reflect pool recall, not fused ranking.

### Observation 5: `bm25_200` ndcg10/recall100/mrr100 are identical to `bm25_100`

The `bm25_200` arm reports the same ndcg10, recall100, and mrr100 as `bm25_100` across all tasks. This is because in offline mode, the ranked list for `bm25_200` is derived from `rows.slice().sort(...)` which uses the same score ordering as the base BM25—extending the pool doesn't change the top-100 ranking.

---

## Experiment Proposals (Ordered by Expected Value)

### 1. Implement actual RRF fusion for offline arms

**Hypothesis:** Reciprocal Rank Fusion of `bm25_100` + `lexical` channels will improve NDCG@10 over either channel alone by combining their complementary signals.

**Implementation:** In `isolate.js`, replace the stub assignments:
```javascript
pools.lexical_rrf = rrf([base, lexical], budget);
pools.lexical_rrf_2x = weightedRrf([base, lexical], [1, 2], budget);
```
instead of `pools.lexical_rrf = pools.lexical`.

**Smoke test:** Run `--offline --task pony --limit 10` and compare `lexical_rrf` ndcg10 against `bm25_100` and `facets`.

---

### 2. Tune `discoveryTerms` parameters (df threshold, term count, length filter)

**Hypothesis:** The current `discoveryTerms` (df ≥ 2, df ≤ 25% of N, length ≥ 3, top 45 terms) admits noisy terms that dilute facet quality. Tightening to df ≥ 3, length ≥ 5, top 8 terms should improve precision of expanded queries.

**Implementation:** Add a parameterized variant:
```javascript
export function tunedDiscoveryTerms(idx, q, base, {minDf=3, maxDf=0.15, minLen=5, topK=8}={}) { ... }
```
Wire into `deterministicFacetRank` as a new arm `tuned_facets`.

**Smoke test:** `--offline --task earth_science --limit 20`; compare recall and ndcg10 against current `facets`.

---

### 3. Add a query-independent structural expansion arm (ID-based token mining)

**Hypothesis:** Document IDs in BRIGHT contain domain-specific tokens (e.g., `leetcode_1234`, `pony_char_05`) that, when indexed, provide a free lexical signal without model calls. Currently `enhancedDocs` appends ID tokens to content, but a separate *ID-only index* could be fused via RRF.

**Implementation:** Build a second index from `d.id` tokens only:
```javascript
const idIdx = indexDocs(docs.map(d => ({id: d.id, content: d.id.replace(/[_/.-]/g, ' ')})));
```
Add arm `id_lexical` = `rank(idIdx, queryTerms(q), excluded, budget)`, then fuse with base via RRF.

**Smoke test:** `--offline --task leetcode --limit 10`; measure whether ID tokens surface gold docs missed by content-only BM25.



### 4. Introduce query-length-adaptive pool budget

**Hypothesis:** Short queries (< 5 tokens) benefit from larger pools (more expansion needed), while long queries (> 15 tokens) are well-served by base BM25 alone. Adaptive budget allocation could improve recall without hurting precision.

**Implementation:** In `generatePools`, compute `budget = baseSize + Math.max(50, 150 - 10 * queryTerms(q).size)` and pass to all arms.

**Smoke test:** `--offline --task psychology --limit 30`; compare recall on short vs. long queries against fixed-budget baseline.

---

### 5. Add stop-word-aware BM25 variant with domain-specific stop lists

**Hypothesis:** The current 68-word stop list is generic. Tasks like `pony` (fiction) or `stackoverflow` (code) have domain-specific high-frequency non-informative terms. A per-corpus IDF-based stop list (remove terms with df > 50% of corpus) could improve BM25 precision.

**Implementation:** Add a post-indexing filter:
```javascript
function pruneStopTerms(idx, threshold=0.5) {
  const stop = new Set([...idx.postings].filter(([,p]) => p.length > idx.N * threshold).map(([t]) => t));
  // rebuild postings without these terms
}
```
Add arm `bm25_pruned`.

**Smoke test:** `--offline --task pony --limit 10`; compare recall100 against baseline.

---

## Risks and Confounders

| Risk | Impact | Mitigation |
|------|--------|-----------|
| `enhancedDocs` appends ID tokens to content, inflating lexical channel artificially | Lexical gains may be partly from ID leakage, not true code-token expansion | Run ablation: `lexical` on raw docs vs. enhanced docs separately |
| `discoveryTerms` uses top-12 BM25 results as seed—errors compound if base is poor | Facet quality is bounded by base retrieval quality | Measure correlation between base recall and facet recall |
| Offline mode zeros out capability probs, making `capability` arm a no-op | Wastes compute; confuses arm comparisons | Remove capability arm from offline runs or replace with static heuristic |
| RRF stubs mean reported `lexical_rrf` metrics are misleading | Summary numbers don't reflect actual fusion behavior | Fix before drawing conclusions from those arms |
| `bm25_200` ranking metrics identical to `bm25_100` | Extending pool without re-ranking is pointless for NDCG | Only report recall for `bm25_200`, or implement score-based re-ranking |

---

## Smoke-Test Plan

```bash
# 1. Verify RRF fix produces different rankings than lexical pool
node isolate.js --task pony --offline --limit 5 --out smoke-rrf
# Assert: lexical_rrf rankedIds ≠ lexical rankedIds for at least 1 query

# 2. Verify tuned facets don't regress recall
node isolate.js --task earth_science --offline --limit 10 --out smoke-tuned
# Assert: tuned_facets recall ≥ facets recall (or document regression)

# 3. Verify ID-only index surfaces new gold docs
node isolate.js --task leetcode --offline --limit 5 --out smoke-id
# Assert: id_lexical addedGold > 0 for at least 1 query

# 4. Timing check: all new arms complete within 2x baseline time
# Assert: meanMs for new arms < 2 × meanMs for bm25_100
```

Each experiment is an isolated code arm, requires no model at runtime, and can be validated on ≤ 20 queries before full-suite commitment.
