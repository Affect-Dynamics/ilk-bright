import test from 'node:test';import assert from 'node:assert/strict';import {indexDocs,rank,queryTerms,metrics,merge,evaluateQuery,excerpt} from './bright.js';
const docs=[{id:'a',content:'pony actor isolation reference capability'},{id:'b',content:'pony actor message concurrency'},{id:'c',content:'reference capability isolation'},{id:'d',content:'horse pasture'}];const idx=indexDocs(docs);
test('BM25 respects exclusions',()=>{const r=rank(idx,queryTerms('pony actor'),['a']);assert.equal(r[0].id,'b');assert(!r.some(x=>x.id==='a'));});
test('binary nDCG',()=>{assert.equal(metrics([{id:'a'}],['a']).ndcg10,1);assert.equal(metrics([{id:'b'},{id:'a'}],['a']).ndcg10,1/Math.log2(3));});
test('merge deduplicates',()=>assert.deepEqual(merge([{id:'a'},{id:'b'}],[{id:'a'},{id:'c'}]).map(x=>x.id),['a','b','c']));
test('four arms, no gold leakage, exclusion and budget',async()=>{let calls=0;const jev=async(state,questions,log)=>{calls++;assert(!JSON.stringify(state).includes('SECRET_GOLD'));assert(!JSON.stringify(state).includes('SECRET_REASON'));assert(!state.candidates?.some(x=>x.id==='d'));log.push({count:Object.keys(questions).length});return Object.fromEntries(Object.keys(questions).map(k=>[k,.8]));};const r=await evaluateQuery(idx,{query:'pony actor isolation',excluded_ids:['d'],gold_ids:['SECRET_GOLD'],reasoning:'SECRET_REASON'},jev,{top:3,batch:10});assert.deepEqual(Object.keys(r.runs),['bm25','rerank','discovery','code','ilk']);assert.equal(calls,2);assert(r.runs.ilk.every(x=>x.id!=='d'));});
test('baseline never invokes Jev',async()=>{const r=await evaluateQuery(idx,{query:'pony'},()=>{throw Error('unexpected')},{mode:'bm25'});assert.equal(r.log.length,0);});
test('excerpt preserves query-relevant window',()=>assert(excerpt('x '.repeat(1500)+'pony actor isolation','pony actor',1000).includes('pony actor')));
import {protectedMerge,codeTokens,capabilityRank,enhancedDocs} from './capabilities.js';
test('protected pool never displaces baseline',()=>assert.deepEqual(protectedMerge([{id:'a'},{id:'b'}],[[{id:'c'},{id:'a'}],[{id:'d'}]],1).map(x=>x.id),['a','b','c']));
test('code splits identifiers',()=>assert(codeTokens('isPrime USize').includes('prime')));
test('capability channel finds nonliteral document and respects exclusions',()=>{const x=indexDocs(enhancedDocs([{id:'a',content:'modulo remainder arithmetic'},{id:'b',content:'pony prime'},{id:'c',content:'modulo remainder'}]));assert.equal(capabilityRank(x,{remainder:.95},['c'])[0].id,'a');});
test('added documents judged once, baseline protected',async()=>{const x=indexDocs([{id:'a',content:'prime pony'},{id:'b',content:'remainder modulo'},{id:'c',content:'integer arithmetic'}]);const seen=[];const j=async(s,qs,log)=>{if(s.candidates)seen.push(...s.candidates.map(d=>d.id));log.push({count:Object.keys(qs).length});return Object.fromEntries(Object.keys(qs).map(k=>[k,k==='remainder'||k==='d0'?.95:.1]));};const r=await evaluateQuery(x,{query:'prime pony'},j,{top:1,extra:2});assert(r.pool.some(d=>d.id==='a'));assert(r.pool.some(d=>d.id==='b'));assert.equal(new Set(seen).size,seen.length);assert.equal(seen.length,r.pool.length);});
import {oracleMetrics,dimensionRuns,DIMENSIONS} from './dimensions.js';
test('oracle uses only retrieved gold and is not a run',()=>{assert.equal(oracleMetrics([{id:'b'},{id:'a'}],['a','c']).ndcg10,1/(1+1/Math.log2(3)));});
test('dimension rankings independent and fixed blend',()=>{const rows=[{id:'a',dimensions:{instruction:1,coverage:1,direct:0,specificity:1}},{id:'b',dimensions:{instruction:0,coverage:0,direct:1,specificity:0}}];const r=dimensionRuns(rows);assert.equal(r.instruction[0].id,'a');assert.equal(r.direct[0].id,'b');assert.equal(r.multi[0].id,'a');});
test('dimensions evaluate full protected pool, no gold, four judgments per document',async()=>{let judged=[];const j=async(s,qs,log)=>{assert(!JSON.stringify(s).includes('SECRET_GOLD'));assert(!JSON.stringify(s).includes('SECRET_REASON'));if(s.capabilities){assert.equal(Object.keys(qs).length,s.candidates.length*4);judged.push(...s.candidates.map(d=>d.id));}log.push({count:Object.keys(qs).length});return Object.fromEntries(Object.keys(qs).map(k=>[k,.8]));};const r=await evaluateQuery(idx,{query:'pony actor',excluded_ids:['d'],gold_ids:['SECRET_GOLD'],reasoning:'SECRET_REASON'},j,{top:2,extra:2,dimensions:true});assert.deepEqual(judged,r.pool.map(x=>x.id));assert.equal(new Set(judged).size,judged.length);assert.deepEqual(Object.keys(r.runs).slice(-5),['instruction','coverage','direct','specificity','multi']);assert(r.dimensionRows.every(x=>DIMENSIONS.every(k=>x.dimensions[k]===.8)));assert(!Object.hasOwn(r.runs,'oracle'));});
import {cleanUnicode,sanitizePayload,makeJev,loadEnv,rerank,modelSettings,rerankRequests,applyRerankGroup} from './bright.js';
test('Unicode sanitization preserves valid pairs and fixes lone surrogates and NUL',()=>{assert.equal(cleanUnicode('é😀\ud800\u0000\udc00'),'é😀���');assert.equal(excerpt('x'.repeat(1799)+'😀'+'z','x').isWellFormed(),true);assert.deepEqual(sanitizePayload({state:{query:'\ud800',candidates:[{text:'😀\udc00'}]}}),{state:{query:'�',candidates:[{text:'😀�'}]}});});
test('drex decisions transport sends noul questions and parses answers',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async(url,opts)=>{assert.equal(url,'https://api.deepinfra.com/v1/decisions');assert.equal(opts.headers.Authorization,'Bearer mock');const p=JSON.parse(opts.body);assert.equal(p.model,'nace-ai/drex-max-v2');assert.equal(p.state.query,'\uFFFD');assert.equal(p.state.candidates[0].text,'\ud83d\ude00\uFFFD');assert.equal(p.questions.d0.type,'noul');assert.equal(p.questions.d0.instructions,'test');return new Response(JSON.stringify({model:'nace-ai/drex-max-v2',answers:{d0:{noul:.8}},usage:{total_tokens:5}}));};const log=[];const scores=await makeJev({key:'mock',audit:true})({query:'\ud800',candidates:[{text:'\ud83d\ude00\udc00'}]},{d0:{type:'noul',instructions:'test'}},log);assert.equal(scores.d0,.8);assert.equal(log.length,1);assert.equal(log[0].request.state.query,'\uFFFD');assert.equal(log[0].model,'nace-ai/drex-max-v2');}finally{globalThis.fetch=original;}});
test('drex transport chunks questions to at most 16 per request',async()=>{const original=globalThis.fetch;try{let calls=0;globalThis.fetch=async(url,opts)=>{calls++;const p=JSON.parse(opts.body),keys=Object.keys(p.questions);assert.ok(keys.length<=16);return new Response(JSON.stringify({answers:Object.fromEntries(keys.map(k=>[k,{noul:.5}]))}));};const questions=Object.fromEntries(Array.from({length:52},(_,i)=>['q'+i,{type:'noul',instructions:'x'}]));const log=[];const scores=await makeJev({key:'mock'})({query:'q'},questions,log);assert.equal(Object.keys(scores).length,52);assert.equal(calls,4);assert.equal(log.length,4);assert.equal(log.reduce((n,e)=>n+e.count,0),52);}finally{globalThis.fetch=original;}});
test('loadEnv reads quoted values, strips comments, and never overrides existing env',async()=>{
 const os=await import('node:os'),nodePath=await import('node:path'),fsp=await import('node:fs/promises');
 const dir=await fsp.mkdtemp(nodePath.join(os.tmpdir(),'env-')),file=nodePath.join(dir,'.env');
 await fsp.writeFile(file,'# c\nexport TEST_LOAD_A = "hello world"\nTEST_LOAD_B=plain # trailing\nTEST_LOAD_C=keep\n');
 process.env.TEST_LOAD_C='preset';
 loadEnv(file);
 assert.equal(process.env.TEST_LOAD_A,'hello world');
 assert.equal(process.env.TEST_LOAD_B,'plain');
 assert.equal(process.env.TEST_LOAD_C,'preset');
 await fsp.rm(dir,{recursive:true,force:true});
 delete process.env.TEST_LOAD_A;delete process.env.TEST_LOAD_B;delete process.env.TEST_LOAD_C;
});
test('rerank clamps batch to 16 and caps excerpt length without duplicating candidates',async()=>{
 const docs=Array.from({length:20},(_,i)=>({id:'d'+i,content:'pony '+('filler word '.repeat(200))}));
 const idx=indexDocs(docs),rows=docs.map(d=>({id:d.id})),seen=[],lens=[];let calls=0;
 const jev=async(state,questions,log)=>{calls++;seen.push(...state.candidates.map(c=>c.id));lens.push(...state.candidates.map(c=>c.text.length));return Object.fromEntries(Object.keys(questions).map(k=>[k,.5]));};
 await rerank(idx,'pony',rows,jev,[],20,300);
 assert.equal(calls,2);assert.equal(seen.length,20);assert.equal(new Set(seen).size,20);assert.ok(Math.max(...lens)<=300);
});
test('scorer normalizes Drex score answers to 0..1 and passes score questions',async()=>{
 const original=globalThis.fetch;try{globalThis.fetch=async(url,opts)=>{const p=JSON.parse(opts.body);assert.equal(p.questions.rel.type,'score');assert.deepEqual(p.questions.rel.criteria,['Not relevant','Marginally relevant','Relevant','Directly answers']);return new Response(JSON.stringify({model:'nace-ai/drex-max-v2',answers:{rel:{type:'score',score:3,probabilities:{'0':0,'1':0,'2':0,'3':1},legend:{},confidence:1}}}));};const log=[];const scores=await makeJev({key:'mock'})({query:'q'},{rel:{type:'score',instructions:'how relevant',criteria:['Not relevant','Marginally relevant','Relevant','Directly answers']}},log);assert.ok(Math.abs(scores.rel-1)<1e-9);}finally{globalThis.fetch=original;}
});
test('rerank grade=score sends score questions and ranks by normalized score',async()=>{
 const docs=[{id:'a',content:'pony'},{id:'b',content:'horse'}],idx=indexDocs(docs);let seenQ;
 const jev=async(state,questions,log)=>{seenQ=questions;return Object.fromEntries(Object.keys(questions).map((k,i)=>[k,i===0?.9:.2]));};
 const out=await rerank(idx,'pony',[{id:'a'},{id:'b'}],jev,[],10,600,'short','score');
 assert.equal(seenQ.d0.type,'score');assert.equal(seenQ.d0.criteria.length,4);assert.equal(out[0].id,'a');
});
test('scorer returns Drex choice probabilities and rerank grade=choice ranks by them',async()=>{
 const original=globalThis.fetch;try{
  globalThis.fetch=async(url,opts)=>{const p=JSON.parse(opts.body);assert.equal(p.questions.c0.type,'choice');assert.deepEqual(Object.keys(p.questions.c0.criteria),['a','b']);return new Response(JSON.stringify({model:'nace-ai/drex-max-v2',answers:{c0:{type:'choice',choice:'b',probabilities:{a:0.3,b:0.7},confidence:0.7}}}));};
  const log=[];const scores=await makeJev({key:'mock'})({query:'q'},{c0:{type:'choice',instructions:'pick',criteria:{a:null,b:null}}},log);
  assert.deepEqual(scores.c0,{a:0.3,b:0.7});
 }finally{globalThis.fetch=original;}
 const docs=[{id:'a',content:'pony'},{id:'b',content:'horse'}],idx=indexDocs(docs);let seenQ;
 const jev=async(state,questions,log_)=>{seenQ=questions;return {c0:{a:.3,b:.7}};};
 const out=await rerank(idx,'pony',[{id:'a'},{id:'b'}],jev,[],10,600,'short','choice');
 assert.equal(seenQ.c0.type,'choice');assert.deepEqual(Object.keys(seenQ.c0.criteria),['a','b']);assert.equal(out[0].id,'b');assert.ok(out[0].jev>out[1].jev);
});
test('rerank grade=choice batches at most 255 options per request',async()=>{
 const docs=Array.from({length:300},(_,i)=>({id:'d'+i,content:'pony'})),idx=indexDocs(docs);let calls=0,maxOpt=0;
 const jev=async(state,questions,log)=>{calls++;const opts=Object.keys(questions.c0.criteria);maxOpt=Math.max(maxOpt,opts.length);return {c0:Object.fromEntries(opts.map(o=>[o,1/opts.length]))};};
 await rerank(idx,'pony',docs.map(d=>({id:d.id})),jev,[],10,600,'short','choice');
 assert.equal(calls,2);assert.equal(maxOpt,255);
});
test('excerpt with max 0 returns full text for full-context grading',()=>{const s='pony '.repeat(1000);assert.equal(excerpt(s,'pony',0),s);});
test('scorer retries 429/5xx responses and succeeds',async()=>{
 const original=globalThis.fetch;try{
  let calls=0;
  globalThis.fetch=async()=>{calls++;if(calls===1)return new Response('{"error":{"type":"rate_limit_error"}}',{status:429,headers:{'retry-after':'0.01'}});return new Response(JSON.stringify({model:'m',answers:{d0:{type:'noul',noul:.6}}}));};
  const log=[];const s=await makeJev({key:'mock'})({query:'q'},{d0:{type:'noul',instructions:'x'}},log);
  assert.equal(calls,2);assert.equal(s.d0,.6);
 }finally{globalThis.fetch=original;}
});
test('choiceStyle articles uses query-string state and full-text option descriptions',()=>{
 const docs=[{id:'a',content:'alpha text'},{id:'b',content:'beta text'}],idx=indexDocs(docs),rows=[{id:'a'},{id:'b'}];
 const g=rerankRequests(idx,'q?',rows,{grade:'choice',choiceStyle:'articles',excerptMax:0})[0];
 assert.equal(typeof g.state,'string');assert.equal(g.state,'"query":"q?"');
 assert.equal(g.questions.question_1.type,'choice');
 assert.equal(g.questions.question_1.instructions,'Which article is most likely to answer the query');
 assert.deepEqual(g.questions.question_1.criteria,{article1:'alpha text',article2:'beta text'});
 const applied=applyRerankGroup(g,{question_1:{article1:.2,article2:.8}});
 assert.ok(applied[1].jev>applied[0].jev);
});
test('modelSettings maps the DeepInfra model name for the Nace host',()=>{
 const s=modelSettings({key:'k',base:'https://console.nace.ai/v1/systemone',model:'nace-ai/drex-max-v2'});
 assert.equal(s.model,'drex-max-v2');assert.equal(s.base,'https://console.nace.ai/v1/systemone');
 const d=modelSettings({key:'k',base:'https://api.deepinfra.com/v1/decisions',model:'nace-ai/drex-max-v2'});
 assert.equal(d.model,'nace-ai/drex-max-v2');
});
test('method prompt style asks whether the document problem needs the same technique',()=>{
 const idx={byId:new Map([['a',{id:'a',content:'x'}],['b',{id:'b',content:'y'}]])};
 const g=rerankRequests(idx,'q?',[{id:'a'},{id:'b'}],{batch:2,excerptMax:0,promptStyle:'method',grade:'noul'})[0];
 const texts=Object.values(g.questions).map(q=>q.instructions);
 assert.equal(texts.length,2);
 assert.ok(texts.every(t=>t.includes('same solution technique')));
 assert.ok(!texts[0].includes('contain evidence'));
});
