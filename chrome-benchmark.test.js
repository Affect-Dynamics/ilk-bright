import test from 'node:test';
import assert from 'node:assert/strict';
import {chromeRank,evaluateChrome} from './chrome-benchmark.js';
test('demotes only explicit chrome and keeps all candidates',()=>{
  const rows=[{id:'a',score:10},{id:'b',score:8},{id:'c',score:7}];
  const flags=new Map([['a',['navigation']],['b',['short-repetition']]]);
  assert.deepEqual(chromeRank(rows,flags,{factor:0.1,limit:3}).map(x=>x.id),['b','c','a']);
});
test('zero demotion reproduces BM25 metrics',()=>{
  const docs=[{id:'a_0.txt',content:'Share'},{id:'a_1.txt',content:'economics evidence'}];
  const long=[{id:'a.txt',content:'Share\neconomics evidence'}];
  const queries=[{id:'q',query:'economics evidence',gold_ids:['a_1.txt'],excluded_ids:[]}];
  const r=evaluateChrome(docs,long,queries,{pool:100,factor:1});
  assert.deepEqual(r.summary.baseline,r.summary.chrome);
});
test('exclusions remain respected',()=>{
  const docs=[{id:'a_0.txt',content:'Share'},{id:'a_1.txt',content:'economics evidence'}];
  const long=[{id:'a.txt',content:'Share\neconomics evidence'}];
  const queries=[{id:'q',query:'economics evidence',gold_ids:['a_1.txt'],excluded_ids:['a_1.txt']}];
  const r=evaluateChrome(docs,long,queries,{pool:100});
  assert.equal(r.summary.chrome.recall100,0);
});
