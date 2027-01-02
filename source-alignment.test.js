import test from 'node:test';
import assert from 'node:assert/strict';
import {alignFragments} from './source-alignment.js';

test('matches fragment to parent by source stem and exact content',()=>{
  const shorts=[{id:'topic/article_2.txt',content:'second paragraph'}];
  const longs=[{id:'topic/article.txt',content:'first paragraph\nsecond paragraph'}];
  const r=alignFragments(shorts,longs);
  assert.equal(r.stats.exactMatches,1);
  assert.equal(r.examples[0].matches[0].offset,16);
});
test('does not match unrelated parents based only on text',()=>{
  const r=alignFragments([{id:'a_1.txt',content:'same'}],[{id:'b.txt',content:'same'}]);
  assert.equal(r.stats.unmatched,1);
});
test('preserves ambiguity instead of guessing',()=>{
  const r=alignFragments([{id:'a_1.txt',content:'match'}],[{id:'a.txt',content:'match'},{id:'a',content:'match'}]);
  assert.equal(r.stats.ambiguousParents,1);
  assert.equal(r.examples[0].matches.length,2);
});
