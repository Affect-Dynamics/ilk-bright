import test from 'node:test';
import assert from 'node:assert/strict';
import {indexDocs} from './bright.js';
import {fullDocumentRank,evaluateFullDocuments} from './full-document-benchmark.js';

const fragments=[
  {id:'article_0.txt',content:'apple'},
  {id:'article_1.txt',content:'banana'},
  {id:'other_0.txt',content:'apple apple'}
];
const parents=[
  {id:'article.txt',content:'apple banana banana'},
  {id:'other.txt',content:'apple apple'}
];
test('full document index retrieves original fragment IDs, never parent IDs',()=>{
  const result=fullDocumentRank(indexDocs(fragments),indexDocs(parents),fragments,'banana',[],{top:3});
  assert.ok(result.some(r=>r.id==='article_0.txt'));
  assert.ok(result.every(r=>fragments.some(d=>d.id===r.id)));
});
test('exclusions apply to parent-expanded fragments',()=>{
  const result=fullDocumentRank(indexDocs(fragments),indexDocs(parents),fragments,'banana',['article_1.txt'],{top:3});
  assert.ok(!result.some(r=>r.id==='article_1.txt'));
});
test('zero parent weight retains original BM25 ordering when local pool covers results',()=>{
  const idx=indexDocs(fragments);
  const {rank,queryTerms}=await import('./bright.js');
  const baseline=rank(idx,queryTerms('apple'),[],3).map(r=>r.id);
  const fused=fullDocumentRank(idx,indexDocs(parents),fragments,'apple',[],{top:baseline.length,fragmentPool:3,parentWeight:0}).map(r=>r.id);
  assert.deepEqual(fused,baseline);
});
test('report includes comparable baseline and full-document arms',()=>{
  const report=evaluateFullDocuments(fragments,parents,[{id:'q',query:'banana',gold_ids:['article_1.txt'],excluded_ids:[]}],{fragmentPool:100,parentPool:2,weights:[1]});
  assert.equal(report.queries,1);
  assert.equal(report.mappedFragments,3);
  assert.ok(report.summary.baseline);
  assert.ok(report.summary.parent_w1);
});
