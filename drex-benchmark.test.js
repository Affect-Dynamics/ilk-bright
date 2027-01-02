import test from 'node:test';
import assert from 'node:assert/strict';
import {blend,rankingQuestion,relevanceLevels} from './drex-benchmark.js';

test('Drex ranking uses a passage-specific ordered score',()=>{
  assert.equal(rankingQuestion('p3').type,'score');
  assert.match(rankingQuestion('p3').instructions,/p3/);
  assert.equal(rankingQuestion('p3').criteria.length,relevanceLevels.length);
});
test('blend promotes high relevance while preserving IDs',()=>{
  const base=[{id:'a',score:3},{id:'b',score:2},{id:'c',score:1}];
  const ranked=blend(base,new Map([['a',0.1],['b',0.9],['c',0.3]]),1);
  assert.deepEqual(ranked.map(r=>r.id),['b','c','a']);
});
test('zero blend retains original order',()=>{
  const base=[{id:'a'},{id:'b'},{id:'c'}];
  assert.deepEqual(blend(base,new Map([['c',1]]),0).map(r=>r.id),['a','b','c']);
});
test('blend rejects invalid weights',()=>assert.throws(()=>blend([],new Map(),2)));
