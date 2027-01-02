import test from 'node:test';
import assert from 'node:assert/strict';
import {headingRelevance,rerankStructure,evaluateStructure} from './section-rerank.js';
test('heading overlap is normalized and ignores stopwords',()=>{
  assert.equal(headingRelevance('### Economic Growth','economic growth outlook'),2/3);
  assert.equal(headingRelevance('Population','interest rates'),0);
});
test('zero weight preserves exact baseline ordering',()=>{
  const rows=[{id:'a',score:5},{id:'b',score:4},{id:'c',score:3}];
  const headings=new Map([['c','interest rates']]);
  assert.deepEqual(rerankStructure(rows,headings,'interest rates',{weight:0}).map(x=>x.id),['a','b','c']);
});
test('positive weight can promote heading match without removing candidates',()=>{
  const rows=[{id:'a',score:5},{id:'b',score:4.9}];
  const headings=new Map([['b','interest rates']]);
  assert.deepEqual(rerankStructure(rows,headings,'interest rates',{weight:0.1}).map(x=>x.id),['b','a']);
});
test('fixed top-100 pool retains recall while order changes',()=>{
  const docs=[{id:'a_0.txt',content:'interest rates'},{id:'a_1.txt',content:'interest rates economic'}];
  const long=[{id:'a.txt',content:'## Economic\ninterest rates\n## Finance\ninterest rates economic'}];
  const queries=[{id:'q',query:'interest rates',gold_ids:['a_0.txt'],excluded_ids:[]}];
  const r=evaluateStructure(docs,long,queries,{pool:100,weights:[0,0.2]});
  assert.equal(r.summary.baseline.recall100,r.summary.w0.2.recall100);
});
