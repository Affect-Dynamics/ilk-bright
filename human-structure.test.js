import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHumanStructure} from './human-structure.js';

test('preserves text and offsets',()=>{
  const text='Intro\n\n# Demand\nPrices change.\n\n## Elasticity\nResponse.';
  const p=parseHumanStructure(text);
  assert.equal(p.length,text.length);
  assert.equal(p.nodes.length,2);
  assert.equal(p.nodes[1].parent,0);
  for(const s of p.passages)assert.equal(text.slice(s.start,s.end),s.text);
  assert.equal(p.passages.map(s=>s.text).join(''),text);
});
test('does not treat decimal or inline list markers as headings',()=>{
  const p=parseHumanStructure('The rate is 1.5 percent.\nA. This is inline prose.\nMore prose.');
  assert.equal(p.nodes.length,0);
});
test('accepts bounded human numbering and extracts references',()=>{
  const text='1. Market forces\n\nSupply shifts.\n\nA. Demand\n\n/wiki/Supply_and_demand';
  const p=parseHumanStructure(text);
  assert.equal(p.nodes.length,2);
  assert.equal(p.nodes[1].parent,0);
  assert.equal(p.references[0].value,'/wiki/Supply_and_demand');
});
test('retains unicode and source text unchanged',()=>{
  const text='Wikipedia:Économie\u2028\n\n# Inflation\nCafé';
  const p=parseHumanStructure(text);
  assert.equal(p.references[0].value,'Wikipedia:Économie');
  assert.equal(p.passages.map(x=>x.text).join(''),text);
});
