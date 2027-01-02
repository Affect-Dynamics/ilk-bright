import test from 'node:test';
import assert from 'node:assert/strict';
import {auditChrome} from './chrome-audit.js';
test('flags navigation and sharing but protects meaningful headings',()=>{
  const docs=[
    {id:'a_0.txt',content:'move to sidebar  hide'},
    {id:'a_1.txt',content:'Share'},
    {id:'a_2.txt',content:'### Revenue'},
    {id:'a_3.txt',content:'Revenue increased by 5 percent.'}
  ];
  const long=[{id:'a.txt',content:docs.map(d=>d.content).join('\n')}];
  const r=auditChrome(docs,long);
  assert.equal(r.stats.likelyChrome,2);
  assert.equal(r.stats.headingProtected,1);
  assert.equal(r.records[2].category,'contentOrUnknown');
  assert.equal(r.records[3].category,'contentOrUnknown');
});
test('cross-source repetition is a signal, not automatic deletion',()=>{
  const docs=['a','b','c'].map(id=>({id:id+'_0.txt',content:'cookie settings'}));
  const long=docs.map(d=>({id:d.id.replace('_0.txt','.txt'),content:d.content}));
  const r=auditChrome(docs,long);
  assert.equal(r.stats.likelyChrome,3);
  assert.equal(r.records.length,3);
});
test('repeated legitimate heading is protected',()=>{
  const docs=[{id:'a_0.txt',content:'### Revenue'}];
  const long=[{id:'a.txt',content:'### Revenue\nbody\n### Revenue'}];
  const r=auditChrome(docs,long);
  assert.equal(r.stats.repeatedExact,1);
  assert.equal(r.stats.likelyChrome,0);
});
