# Affect Dynamics - ilk

**Reasoning-intensive retrieval powered by ilk and a DeepInfra decision-model scorer (default `nace-ai/drex-max-v2`).**

[BRIGHT benchmark](https://brightbenchmark.github.io/) · [Benchmark results](suite-blind/suite-summary.json) · [Evaluation methodology](EVALUATION.md)

## Benchmark results

Meridian achieved **28.99 nDCG@10** on the full BRIGHT short-document benchmark using enhanced lexical retrieval and Jev relevance judgments. The result placed **21st on the official BRIGHT leaderboard**. BRIGHT's official metric function reproduced our local scores across all twelve datasets for both evaluated configurations.

| Configuration | Macro nDCG@10 (×100) |
|---|---:|
| BM25-100 + Jev | 24.84 |
| BM25-200 + Jev | 27.53 |
| **Enhanced lexical + Jev (Meridian)** | **28.99** |
| Capability discovery + Jev | 25.92 |
| Combined expansion + Jev | 27.55 |
| Frozen 90/10 + Jev | 28.90 |

The full experiment covers 12 datasets, 1,384 queries, 48,075 API requests and 529,788 probabilistic judgments across six configurations. These totals reflect the shared experiment, not the standalone serving cost of Meridian.

| Dataset | Meridian | Frozen 90/10 |
|---|---:|---:|
| Biology | 32.00 | 32.41 |
| Earth Science | 42.28 | 42.37 |
| Economics | 31.16 | 32.07 |
| Pony | 24.32 | 22.32 |
| Psychology | 30.21 | 30.57 |
| Robotics | 31.99 | 32.13 |
| Stack Overflow | 34.10 | 34.08 |
| Sustainable Living | 35.04 | 34.91 |
| AoPS | 7.90 | 8.00 |
| LeetCode | 35.63 | 35.36 |
| TheoremQA Theorems | 21.17 | 20.66 |
| TheoremQA Questions | 22.06 | 21.97 |
| **Macro average** | **28.99** | **28.90** |

## Architecture

Meridian is the public-facing retrieval system. ilk is its Node.js engine, and the configured DeepInfra decision-model scorer (default `nace-ai/drex-max-v2`) supplies numeric relevance judgments. The primary configuration preserves 100 BM25 candidates, adds up to 100 unique enhanced lexical candidates, and deterministically ranks the resulting pool using the scorer's relevance scores. The final output contains at most 100 document IDs.

The retrieval pipeline does not generate query rewrites, reasoning traces or answers, and does not use dense embedding retrieval. This describes the pipeline interface, not undisclosed hosted-model internals or training.

The six-arm experiment shares relevance judgments over a deduplicated candidate union. The frozen 90/10 arm reserves ten expansion slots for capability discovery, but is an ablation rather than the winning configuration. Descriptive IDs were excluded from searchable enhanced text and masked in model requests; original IDs still influence deterministic ordering. Gold labels are used only for evaluation.

## Reproduce

Requires Node.js 22+ and a DeepInfra API key. In PowerShell:

```powershell
npm ci
node --test
$env:DEEPINFRA_API_KEY = "your-key"
node suite.js --cache data --out suite-blind-repro
```

The scorer endpoint and model default to `https://api.deepinfra.com/v1/decisions` and `nace-ai/drex-max-v2`; override with `DEEPINFRA_BASE` and `MODEL_ID`. The API is TypeSafe System One compatible and accepts at most 16 questions per request; the client chunks automatically. Token cost is dominated by reranking the candidate union: use `--excerpt` to cap per-document text, `--batch` (max 16) to minimize requests without re-sending state, and `--arms` to judge only the arms you need. `--profile published` (default) restores the 21st-place scoring settings (six published arms, excerpt 1800, batch 10, original rerank prompt); `--profile cheap` uses a small arm shortlist with shorter excerpts and the short prompt; `--profile full` is the best-quality configuration found so far (lexical pool, full document text `excerpt 0`, original noul prompt, batch 16; higher token cost, best nDCG@10). Explicit `--arms`/`--batch`/`--excerpt` override the profile. `--diversify` (in `isolate.js` and `suite.js`) post-processes the final ranking so the top 10 contains at most one document per source-article family (extension and trailing `_N` chunk suffix stripped) before filling the rest in original order; re-scoring the saved earth_science full-profile judgments with it raised nDCG@10 from 0.4385 to 0.4543 (MRR 0.5651 → 0.5753) and reduced zero-nDCG queries from 26 to 24 with no new API calls, and the flag is recorded in config hashes so diversified and non-diversified reports are distinguished. The deterministic `lexical_coverage` arm (profile `fullcov`) appends a coverage+title channel to the lexical pool: documents are scored by stemmed distinct-term IDF coverage of their content text plus half-weight IDF coverage of the tokens of their document ID, with no term frequency or length normalization. `--coverage-size` (default 100) sets how many extra candidates the channel may add after the lexical pool, and `--max-docs` (now up to 400) caps the judged union (default 200 leaves the arm identical to `lexical`). Offline over all 116 earth_science queries with 300-doc unions, this raised pool recall from 0.5909 to 0.8323, cut queries with no gold in the pool from 18 to 3, and rescued 28 queries with no API calls. Drex `noul` judgments are deterministic for an identical request (re-issued batches reproduced saved judgments to three decimals) but depend on which candidates share the request: the same document scored alone versus inside a 14-document batch shifted by up to ~0.7, so appending candidates re-rolls the whole rerank. `--profile rescue` (arm `lexical_rescue`) is the low-cost fallback: the 200-doc lexical pool is judged first and coverage extras are only requested when the first-pass maximum relevance is below `--coverage-threshold` (default 0.5; 13 of 116 earth_science queries trigger), with the extras judged in their own requests and merged so first-pass judgments are never re-rolled. With `--coverage-size 20`, smoke tests on two triggered queries moved nDCG@10 from 0 to 0.9197 (query 40, 236k vs 58k tokens) and from 0.0784 to 0.1478 (query 29, 90k vs 56k tokens). `--grade score` swaps the binary `noul` rerank question for a Drex-native four-level `score` question (answers are much more verbose, so it costs more output tokens). `--grade choice` asks one Drex `choice` question with up to 255 candidate IDs as options, returning a probability distribution over candidates in a single request per ≤255 candidates. `--excerpt 0` sends each candidate's full document text for full-context decision grading (larger token cost on long documents). Verified runtime limits: ≤16 questions per request and ≤255 choice options (the `/api` JSON schema's 64/52 figures are stale). Scorer selection is env-driven via `modelSettings()`: `MODEL_API_KEY`/`NACE_API_KEY`/`DEEPINFRA_API_KEY`, `MODEL_BASE`/`DEEPINFRA_BASE`, and `MODEL_ID`. For Nace on-demand set `MODEL_BASE=https://console.nace.ai/v1/systemone` and `MODEL_ID=drex-latest` (or `drex-max-v2`); a `nace-ai/` prefix is stripped automatically when the Nace host is used. The async batch API (`batch-run.mjs`, `batch-client.mjs`) targets `https://console.nace.ai/v1/batches` (override with `BATCH_BASE`), but that route currently returns 404 on `console.nace.ai`, so batch mode is unavailable until Nace enables it there — use on-demand `isolate.js` for now. `--max-docs` (default 200, range 1–400) deterministically caps the candidate union sent to the scorer: the BM25-100 baseline is kept in order and remaining slots are filled by RRF over the active arms' pool ranks (ties by id); unjudged candidates rank last. Per-query and total input/output token counts are recorded in the report/summary. The 28.99 benchmark figures above were produced with the earlier Jev scorer and are retained as historical results.

The runner downloads BRIGHT data, evaluates all twelve tasks sequentially, and checkpoints reports. Repeat the identical command to resume. Default child heap is 8192 MB; use --heap 4096 if appropriate. The original run used dataset revision main, frozen v0.4.1 isolation logic and the v0.4.2 suite wrapper. Existing cache files are reused; use a fresh cache to pin a different revision. The checked-in summaries are historical results, not resume checkpoints.

## Affective Method engineering review

Copy `.env.example` to `.env` and set `AFFECTIVE_API_KEY`. The reviewer reads the retrieval source and any per-dataset summaries found under `round-two-nojev`, then writes recommendations to a Markdown file. It does not process or modify benchmark queries or documents, and it does not add a model call to retrieval.

```bash
node affective-review.mjs --runs round-two-nojev --out affective-method-review.md
```

## Evaluation

See [EVALUATION.md](EVALUATION.md) for the official metric validation, score export commands, limitations and reproduction steps. The retrieval engine is Node.js; Python is needed only to run BRIGHT's official metric function.

## Repository layout

- `suite.js`: full-suite runner
- `isolate.js`: frozen six-arm experiment
- `bright.js`: earlier retrieval experiments
- `suite-blind/`: committed summaries and evaluation comparison
- `export-scores.mjs`: converts saved rankings to BRIGHT score files
- `eval-only.py`: evaluates saved rankings using BRIGHT's metric function
- [Development history](docs/development-history.md): earlier versions and experimental notes

Benchmark corpus, credentials, full reports and generated score files are excluded from Git.


## Contact

Affect Dynamics  
Jonathan Turner, President – Systems Architect  
Email: [jon@affectdynamics.ad](mailto:jon@affectdynamics.ad)  
GitHub: [@jonaffdyn](https://github.com/jonaffdyn)  
Website: [affectdynamics.ad](https://affectdynamics.ad)
