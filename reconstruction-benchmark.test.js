import test from 'node:test';
import assert from 'node:assert/strict';
import {reconstruct,evaluate} from './reconstruction-benchmark.js';
const long=[{id:'topic/article.txt',content:'# Parent\n\n## Child\n\nAlpha evidence.\n\nBeta evidence.'}];
const short=[{id:'topic/article_0.txt',content:'Alpha evidence.'},{id:'topic/article_1.txt',content:'Beta evidence.'},{id:'other_0.txt',content:'Unmatched evidence.'}];
test('recovers section and neighbor context without altering fragment identities',()=>{
  const r=reconstruct(short,long);
  assert.equal(r.stats.exact,2);
  assert.equal(r.stats.unmatched,1);
  assert.equal(r.section.get(short[0].id),'Parent > Child');
  assert.match(r.context.get(short[0].id),/Beta evidence/);
});
test('does not invent offsets for repeated text',()=>{
  const r=reconstruct([{id:'topic/article_0.txt',content:'repeat'}],[{id:'topic/article.txt',content:'repeat repeat'}]);
  assert.equal(r.stats.repeated,1);
  assert.equal(r.stats.unmatched,1);
});
test('keeps unmatched fragments and evaluates three arms',()=>{
  const q=[{id:'q',query:'Beta evidence',excluded_ids:[],gold_ids:[short[1].id]}];
  const r=evaluate(short,long,q);
  assert.equal(r.documents,3);
  assert.deepEqual(Object.keys(r.summary),['baseline','section','context']);
});
