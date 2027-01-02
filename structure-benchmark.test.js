import test from 'node:test';
import assert from 'node:assert/strict';
import {fields,structureIndex,structureRank,evaluate} from './structure-benchmark.js';
import {rank,queryTerms} from './bright.js';

test('extracts field terms without document IDs',()=>{
  const f=fields('# Alpha guide\n**Beta** and [Gamma](https://example.org)');
  assert.deepEqual(f.heading,['alpha','guide']);
  assert.deepEqual(f.bold,['beta']);
  assert.deepEqual(f.link,['gamma']);
});
test('zero weights exactly reproduce BM25 ranking',()=>{
  const docs=[{id:'secret_alpha',content:'alpha alpha'},{id:'b',content:'# alpha'},{id:'c',content:'beta'}];
  const idx=structureIndex(docs),q=queryTerms('alpha');
  assert.deepEqual(structureRank(idx,q,[],100,{heading:0,bold:0,link:0}),rank(idx.base,q,[],100));
});
test('heading boost can change ordering while respecting exclusions',()=>{
  const docs=[{id:'a',content:'alpha alpha alpha'},{id:'b',content:'# alpha'},{id:'c',content:'beta'}];
  const idx=structureIndex(docs);
  assert.equal(structureRank(idx,queryTerms('alpha'),[],2,{heading:10,bold:0,link:0})[0].id,'b');
  assert.equal(structureRank(idx,queryTerms('alpha'),['b'],2,{heading:10,bold:0,link:0})[0].id,'a');
});
test('evaluates same gold labels for both arms',async()=>{
  const docs=[{id:'a',content:'alpha alpha'},{id:'b',content:'# alpha'}];
  const examples=[{id:'q',query:'alpha',gold_ids:['b'],excluded_ids:[]}];
  const result=await evaluate(docs,examples,{heading:5,bold:0,link:0});
  assert.equal(result.queries,1);
  assert.ok(result.structure.ndcg10>=result.baseline.ndcg10);
});
