import test from 'node:test';
import assert from 'node:assert/strict';
import {indexDocs} from './bright.js';
import {CAPABILITIES,enhancedDocs,codeTokens,codeTokensDedup,enhancedDocsDedup} from './capabilities.js';
import {generatePools,runQuery,summarize,ARMS,candidateStats} from './isolate.js';
const probs=Object.fromEntries(CAPABILITIES.map(([id])=>[id,id==='remainder'?.99:0]));
const docs=[...Array.from({length:8},(_,i)=>({id:'base'+i,content:'prime '+ 'word '.repeat(i+1)})),{id:'gold',content:'modulo remainder divisibility'},{id:'excluded',content:'prime modulo'}];
const idx=indexDocs(docs),ex=indexDocs(enhancedDocs(docs)),e={id:'q',query:'prime',gold_ids:['gold'],excluded_ids:['excluded']};
test('equal budgets, preserved baseline, fallback and exclusions',()=>{const {pools,fallback}=generatePools(idx,ex,e.query,e.excluded_ids,probs,{baseSize:2,budget:4});for(const a of ARMS){assert.equal(pools[a].length,a==='bm25_100'?2:4);assert.deepEqual(pools[a].slice(0,2),pools.bm25_100);assert.ok(!pools[a].some(r=>r.id==='excluded'));}assert.ok(pools.capability.some(r=>r.id==='gold'));assert.equal(fallback.capability,1);});
test('matched union judged once, no gold labels in requests, rescue',async()=>{const seen=new Set();const jev=async(state,questions,log)=>{assert.ok(!('gold' in state));for(const c of state.candidates){assert.ok(!seen.has(c.id));seen.add(c.id);}log.push({count:Object.keys(questions).length});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,c.id==='gold'?.99:.1]));};const r=await runQuery(idx,ex,e,jev,{probs,baseSize:2,budget:4});assert.equal(seen.size,r.unionSize);assert.equal(r.arms.capability.metrics.ndcg10,1);assert.equal(r.arms.bm25_200.metrics.ndcg10,0);assert.equal(r.unique.capabilityRescue,true);assert.equal(summarize([r]).arms.capability.rescued,1);});
test('offline mode never calls Jev and scores deterministic rankings',async()=>{const options={probs,offline:true,baseSize:2,budget:4},r=await runQuery(idx,ex,e,()=>{throw Error('unexpected call')},options),again=await runQuery(idx,ex,e,()=>{throw Error('unexpected call')},options);assert.equal(r.posts,0);assert.ok(Number.isFinite(r.arms.capability.metrics.ndcg10));assert.equal(r.arms.capability.oracle,1);assert.ok(Number.isFinite(r.arms.tuned_facets.metrics.ndcg10));assert.deepEqual(r.arms.tuned_facets.rankedIds,again.arms.tuned_facets.rankedIds);});
test('candidate recall includes relevant documents beyond rank 100',()=>{const rows=Array.from({length:200},(_,i)=>({id:String(i)}));assert.equal(candidateStats(rows,['150'],rows.slice(0,100)).recall,1);});
test('blind judgments expose aliases only',async()=>{const jev=async(state,questions,log)=>{assert.ok(state.candidates.every(c=>/^doc_\d+$/.test(c.id)));assert.ok(Object.values(questions).every(q=>!q.instructions.includes('gold')));log.push({count:Object.keys(questions).length});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,c.text.includes('modulo')?.99:.1]));};const r=await runQuery(idx,ex,e,jev,{probs,blind:true,baseSize:2,budget:4});assert.equal(r.arms.capability.rankedIds[0],'gold');});

test('frozen allocation reserves ten capability seats, deduplicates, preserves baseline',async()=>{
 const {allocate90_10}=await import('./isolate.js');
 const rows=(prefix,n)=>Array.from({length:n},(_,i)=>({id:prefix+i}));
 const base=rows('b',100),cap=rows('c',100),lex=[...base,...cap.slice(0,10),...rows('l',100)];
 const a=allocate90_10(base,lex,cap,[...base,...rows('x',100)]);
 assert.equal(a.rows.length,200);assert.equal(new Set(a.rows.map(r=>r.id)).size,200);
 assert.deepEqual(a.rows.slice(0,100),base);assert.deepEqual(a.rows.slice(100,110),cap.slice(0,10));
 assert.equal(a.capabilitySeats,10);assert.equal(a.lexicalSeats,90);assert.equal(a.fallback,0);
});
test('allocation backfills missing capability quota deterministically',async()=>{
 const {allocate90_10}=await import('./isolate.js');
 const rows=(prefix,n)=>Array.from({length:n},(_,i)=>({id:prefix+i}));
 const base=rows('b',100),lex=rows('l',100),cap=rows('c',3),extended=[...base,...rows('x',100)];
 const a=allocate90_10(base,lex,cap,extended);
 assert.equal(a.rows.length,200);assert.equal(a.capabilitySeats,3);assert.equal(a.lexicalSeats,90);assert.equal(a.fallback,7);
 assert.deepEqual(a.rows,allocate90_10(base,lex,cap,extended).rows);
});
test('offline capability arm derives deterministic probabilities instead of zeroing',async()=>{
 const r=await runQuery(idx,ex,{id:'q',query:'modulo remainder divisibility',gold_ids:['gold'],excluded_ids:['excluded']},()=>{throw Error('unexpected call')},{offline:true,baseSize:2,budget:4});
 assert.ok(r.probs.remainder>=.55);
 assert.ok(r.channels.capability.length>0);
 assert.ok(r.arms.capability.recall>0);
});
test('RRF arms build fused candidate pools instead of aliasing lexical',()=>{
 const {pools}=generatePools(idx,ex,e.query,e.excluded_ids,probs,{baseSize:2,budget:4});
 assert.notStrictEqual(pools.lexical_rrf,pools.lexical);
 assert.notStrictEqual(pools.lexical_rrf_2x,pools.lexical_rrf);
 for(const a of ['lexical_rrf','lexical_rrf_2x']){assert.equal(pools[a].length,4);assert.deepEqual(pools[a].slice(0,2),pools.bm25_100);}
});
test('online fused ranking blends deterministic and Jev order; ties are deterministic',async()=>{
 const {onlineRanking}=await import('./isolate.js');
 const rows=[{id:'a',score:3},{id:'b',score:2},{id:'c',score:1}],judged=new Map([['a',.1],['b',.2],['c',.9]]),tied=new Map([['a',.5],['b',.5],['c',.5]]);
 assert.deepEqual(onlineRanking('lexical',rows,judged).map(r=>r.id),['c','b','a']);
 assert.deepEqual(onlineRanking('lexical_fused',rows,judged).map(r=>r.id),['c','a','b']);
 assert.deepEqual(onlineRanking('lexical',rows,tied).map(r=>r.id),['a','b','c']);
});
test('lexical_dedup arm uses deduplicated identifier tokens',()=>{
 const t=codeTokens('isPrime prime'),dedup=codeTokensDedup('isPrime prime');
 assert.ok(t.length>new Set(t).size);
 assert.equal(dedup.length,new Set(dedup).size);
 const exDedup=indexDocs(enhancedDocsDedup(docs));
 const {pools}=generatePools(idx,ex,e.query,e.excluded_ids,probs,{baseSize:2,budget:4,exDedup});
 assert.equal(pools.lexical_dedup.length,4);
 const {pools:p2}=generatePools(idx,ex,e.query,e.excluded_ids,probs,{baseSize:2,budget:4});
 assert.equal(p2.lexical_dedup.length,4);
});
test('arms selector restricts the judged union and reported arms',async()=>{
 const {setActiveArms,getActiveArms,runQuery}=await import('./isolate.js');
 setActiveArms(['lexical']);
 try{
  const r=await runQuery(idx,ex,e,()=>{throw Error('unexpected call')},{offline:true,baseSize:2,budget:4});
  assert.deepEqual(Object.keys(r.arms),['lexical']);
  assert.ok(r.unionSize<=4);
 }finally{setActiveArms(ARMS);}
 assert.equal(getActiveArms().length,ARMS.length);
});
test('published profile matches the 21st-place configuration',async()=>{
 const {PROFILES,PUBLISHED_ARMS}=await import('./isolate.js');
 assert.equal(PROFILES.published.arms.length,6);assert.deepEqual(PROFILES.published.arms,PUBLISHED_ARMS);
 assert.equal(PROFILES.published.excerpt,1800);assert.equal(PROFILES.published.batch,10);assert.equal(PROFILES.published.prompt,'original');
});
test('online run skips capability discovery when no active arm needs capability probabilities',async()=>{
 const {setActiveArms,runQuery}=await import('./isolate.js');
 setActiveArms(['lexical']);
 try{
  const calls=[];const jev=async(state,questions,log)=>{const ks=Object.keys(questions);calls.push(ks);log.push({count:ks.length,usage:{input_tokens:1,output_tokens:0}});return Object.fromEntries(ks.map(k=>[k,.5]));};
  const r=await runQuery(idx,ex,e,jev,{baseSize:2,budget:4});
  assert.ok(calls.length>0&&calls.every(ks=>ks.every(k=>k.startsWith('d'))));
  assert.ok(r.questions>=1&&r.questions<=4);
 }finally{setActiveArms(ARMS);}
});
test('selectUnion deterministically caps judged docs at maxDocs and protects the BM25 baseline',async()=>{
 const {selectUnion}=await import('./isolate.js');
 const mk=(p,n)=>Array.from({length:n},(_,i)=>({id:p+i}));
 const base=mk('b',100),lex=[...base,...mk('l',100)],fac=[...base,...mk('f',100)];
 const pools={bm25_100:base,lexical:lex,facets:fac};
 const u=selectUnion(pools,['lexical','facets'],200);
 assert.equal(u.length,200);assert.equal(new Set(u.map(r=>r.id)).size,200);
 assert.deepEqual(u.slice(0,100).map(r=>r.id),base.map(r=>r.id));
 assert.deepEqual(selectUnion(pools,['lexical','facets'],200).map(r=>r.id),u.map(r=>r.id));
});
test('unjudged candidates rank after judged ones',async()=>{
 const {onlineRanking}=await import('./isolate.js');
 const rows=[{id:'a'},{id:'b'},{id:'c'}],judged=new Map([['a',.2],['c',.9]]);
 assert.deepEqual(onlineRanking('lexical',rows,judged).map(r=>r.id),['c','a','b']);
});
test('familyOf strips extension and chunk suffix',async()=>{
 const {familyOf}=await import('./isolate.js');
 assert.equal(familyOf('dir/Hadley_cell6_1.txt'),'dir/Hadley_cell6');
 assert.equal(familyOf('dir/Hadley_cell6.txt'),'dir/Hadley_cell6');
 assert.equal(familyOf('dir/Article_12.txt'),'dir/Article');
 assert.equal(familyOf('plain'),'plain');
});
test('family diversification caps one document per source family in the top ten',async()=>{
 const {onlineRanking,diversifyRanking}=await import('./isolate.js');
 const rows=[{id:'d/X_1.txt'},{id:'d/X_2.txt'},{id:'d/X.txt'},{id:'d/Y_1.txt'},{id:'d/Y_2.txt'},{id:'z'}];
 const judged=new Map([['d/X_1.txt',.9],['d/X_2.txt',.8],['d/X.txt',.7],['d/Y_1.txt',.6],['d/Y_2.txt',.5],['z',.4]]);
 assert.deepEqual(onlineRanking('lexical',rows,judged).map(r=>r.id),['d/X_1.txt','d/X_2.txt','d/X.txt','d/Y_1.txt','d/Y_2.txt','z']);
 assert.deepEqual(onlineRanking('lexical',rows,judged,{diversify:true}).map(r=>r.id),['d/X_1.txt','d/Y_1.txt','z','d/X_2.txt','d/X.txt','d/Y_2.txt']);
 assert.deepEqual(diversifyRanking(onlineRanking('lexical',rows,judged)).map(r=>r.id),onlineRanking('lexical',rows,judged,{diversify:true}).map(r=>r.id));
});
test('runQuery applies family diversification to the ranked arm',async()=>{
 const {setActiveArms,runQuery}=await import('./isolate.js');
 const docs2=[{id:'d/F_1.txt',content:'alpha alpha'},{id:'d/F_2.txt',content:'alpha alpha'},{id:'d/F_3.txt',content:'alpha alpha'},{id:'d/G_1.txt',content:'alpha beta'},{id:'d/H_1.txt',content:'alpha gamma'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2));
 const e2={id:'q',query:'alpha beta',gold_ids:['d/G_1.txt'],excluded_ids:[]};
 const jev=async(state,questions,log)=>{log.push({count:Object.keys(questions).length});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,c.id.startsWith('d/F_')?.9:c.id==='d/G_1.txt'?.5:.4]));};
 setActiveArms(['lexical']);
 try{
  const plain=await runQuery(idx2,ex2,e2,jev,{probs,baseSize:4,budget:5,diversify:false});
  const diverse=await runQuery(idx2,ex2,e2,jev,{probs,baseSize:4,budget:5,diversify:true});
  assert.ok(plain.arms.lexical.rankedIds.slice(0,3).every(id=>id.startsWith('d/F_')));
  assert.deepEqual(diverse.arms.lexical.rankedIds.slice(0,5),['d/F_1.txt','d/G_1.txt','d/H_1.txt','d/F_2.txt','d/F_3.txt']);
 }finally{setActiveArms(ARMS);}
});
test('coverage stemming normalizes plurals and verb endings',async()=>{
 const {stemToken}=await import('./isolate.js');
 assert.equal(stemToken('cells'),'cell');
 assert.equal(stemToken('clouds'),'cloud');
 assert.equal(stemToken('bodies'),'body');
 assert.equal(stemToken('heating'),'heat');
 assert.equal(stemToken('warmed'),'warm');
 assert.equal(stemToken('gas'),'gas');
 assert.equal(stemToken('55'),'55');
});
test('coverage channel ranks distinct-term coverage and honors exclusions',async()=>{
 const {buildCoverageIndex,coverageRank,COVERAGE_TITLE_WEIGHT}=await import('./isolate.js');
 assert.equal(COVERAGE_TITLE_WEIGHT,.5);
 const docs2=[
  {id:'t/mining/Feature_extraction_2.txt',content:'Hadley cells circulation atmospheric'},
  {id:'t/unrelated/Other.txt',content:'Hadley cells circulation atmospheric weather'},
  {id:'t/mining/Hadley_cell2.txt',content:'atmospheric circulation'},
  {id:'t/mining/Hadley_cell3.txt',content:'atmospheric circulation'}
 ];
 const cov=buildCoverageIndex(docs2);
 const q='What drives Hadley cells and atmospheric circulation?';
 const ranked=coverageRank(cov,q,[],4);
 assert.equal(ranked[0].id,'t/mining/Feature_extraction_2.txt');
 assert.deepEqual(ranked.slice(2).map(r=>r.id),['t/mining/Hadley_cell2.txt','t/mining/Hadley_cell3.txt']);
 const without=coverageRank(cov,q,['t/mining/Feature_extraction_2.txt'],4);
 assert.ok(!without.some(r=>r.id==='t/mining/Feature_extraction_2.txt'));
 assert.equal(without[0].id,'t/unrelated/Other.txt');
});
test('lexical_coverage arm appends coverage candidates to the lexical pool',async()=>{
 const {buildCoverageIndex,generatePools}=await import('./isolate.js');
 const docs2=[{id:'d/a.txt',content:'alpha beta'},{id:'d/b.txt',content:'alpha beta gamma'},{id:'d/c.txt',content:'delta epsilon'},{id:'d/excluded.txt',content:'alpha beta gamma'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2)),cov=buildCoverageIndex(docs2);
 const {pools,fallback}=generatePools(idx2,ex2,'alpha beta gamma',['d/excluded.txt'],probs,{baseSize:1,budget:2,coverage:cov,coverageSize:2});
 assert.deepEqual(pools.lexical_coverage.slice(0,2).map(r=>r.id),pools.lexical.map(r=>r.id));
 assert.ok(pools.lexical_coverage.length>=2&&pools.lexical_coverage.length<=4);
 assert.ok(!pools.lexical_coverage.some(r=>r.id==='d/excluded.txt'));
 assert.equal(fallback.lexical_coverage,0);
 assert.ok(Array.isArray(pools.lexical_coverage));
 const {pools:p2}=generatePools(idx2,ex2,'alpha beta gamma',[],probs,{baseSize:1,budget:2});
 assert.equal(p2.lexical_coverage,p2.lexical);
});
test('runQuery judges coverage candidates and scores the arm offline',async()=>{
 const {buildCoverageIndex,setActiveArms,runQuery}=await import('./isolate.js');
 const docs2=[{id:'d/a.txt',content:'alpha beta'},{id:'d/b.txt',content:'alpha alpha alpha alpha beta'},{id:'d/c.txt',content:'alpha beta gamma'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2)),cov=buildCoverageIndex(docs2);
 const e2={id:'q',query:'alpha beta gamma',gold_ids:['d/c.txt'],excluded_ids:[]};
 setActiveArms(['lexical_coverage']);
 try{
  const seen=[];
  const jev=async(state,questions,log)=>{seen.push(...state.candidates.map(c=>c.id));log.push({count:Object.keys(questions).length});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,c.text.includes('gamma')?.99:.1]));};
  const r=await runQuery(idx2,ex2,e2,jev,{probs,baseSize:2,budget:3,coverage:cov,coverageSize:2,maxDocs:5});
  assert.equal(new Set(seen).size,r.unionSize);
  assert.ok(r.unionSize>=3&&r.unionSize<=5);
  assert.ok(Object.keys(r.arms).includes('lexical_coverage'));
  assert.equal(r.arms.lexical_coverage.metrics.ndcg10,1);
  const off=await runQuery(idx2,ex2,e2,()=>{throw Error('unexpected call')},{probs,offline:true,baseSize:2,budget:3,coverage:cov,coverageSize:2,maxDocs:5});
  assert.equal(off.posts,0);
  assert.ok(Number.isFinite(off.arms.lexical_coverage.metrics.ndcg10));
 }finally{setActiveArms(ARMS);}
});
test('fullcov profile selects the coverage arm with the full-text prompt',async()=>{
 const {PROFILES}=await import('./isolate.js');
 assert.deepEqual(PROFILES.fullcov,{arms:['lexical_coverage'],batch:16,excerpt:0,prompt:'original'});
 assert.deepEqual(PROFILES.rescue,{arms:['lexical_rescue'],batch:16,excerpt:0,prompt:'original'});
 assert.deepEqual(PROFILES.aops,{arms:['lexical'],batch:16,excerpt:0,prompt:'method'});
});
test('filterDocsByPrefix scopes the corpus to the given id prefixes',async()=>{
 const {filterDocsByPrefix}=await import('./isolate.js');
 const ds=[{id:'aops_2020_X/Problem_1'},{id:'math_train_algebra_1'},{id:'math_test_algebra_2'},{id:'aqua_rat_1'},{id:'camel_3'}];
 assert.deepEqual(filterDocsByPrefix(ds,['aops_','math_train','math_test']).map(d=>d.id),['aops_2020_X/Problem_1','math_train_algebra_1','math_test_algebra_2']);
 assert.deepEqual(filterDocsByPrefix(ds,['aqua_rat']).map(d=>d.id),['aqua_rat_1']);
 assert.equal(filterDocsByPrefix(ds,[]).length,0);
});
test('lexical_rescue judges coverage extras only when first-pass confidence is low',async()=>{
 const {buildCoverageIndex,setActiveArms,runQuery}=await import('./isolate.js');
 const docs2=[{id:'d/a.txt',content:'alpha beta'},{id:'d/b.txt',content:'alpha gamma'},{id:'d/c.txt',content:'alpha delta'},{id:'d/e.txt',content:'beta gamma delta'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2)),cov=buildCoverageIndex(docs2);
 const e2={id:'q',query:'beta gamma delta',gold_ids:['d/e.txt'],excluded_ids:[]};
 setActiveArms(['lexical_rescue']);
 try{
  const lowJev=async(state,questions,log)=>{log.push({count:Object.keys(questions).length,usage:{input_tokens:1}});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,.1]));};
  const low=await runQuery(idx2,ex2,e2,lowJev,{probs,baseSize:1,budget:2,maxDocs:2,coverage:cov,coverageSize:3,coverageThreshold:.5});
  assert.equal(low.unionSize,low.arms.lexical_rescue.candidateIds.length);
  assert.ok(low.unionSize>2,'coverage extras judged');
  assert.ok(low.posts>=2);
  assert.ok(Object.keys(low.judgments).length>2);
  assert.equal(low.arms.lexical_rescue.size,low.arms.lexical_rescue.candidateIds.length);
  const confidentJev=async(state,questions,log)=>{log.push({count:Object.keys(questions).length,usage:{input_tokens:1}});return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,.9]));};
  const confident=await runQuery(idx2,ex2,e2,confidentJev,{probs,baseSize:1,budget:2,maxDocs:2,coverage:cov,coverageSize:3,coverageThreshold:.5});
  assert.equal(confident.unionSize,2);
  assert.equal(confident.arms.lexical_rescue.candidateIds.length,2);
  assert.equal(Object.keys(confident.judgments).length,2);
  const off=await runQuery(idx2,ex2,e2,()=>{throw Error('unexpected call')},{probs,offline:true,baseSize:1,budget:2,maxDocs:2,coverage:cov,coverageSize:3});
  assert.equal(off.posts,0);
  assert.equal(off.unionSize,2);
 }finally{setActiveArms(ARMS);}
});
test('deterministicTechniques flags techniques whose vocabulary appears in the query',async()=>{
 const {deterministicTechniques}=await import('./capabilities.js');
 const p=deterministicTechniques('What is the remainder when 2^100 is divided by 7? Use Fermat little theorem and modular arithmetic.');
 assert.ok(p.flt>=.55);
 assert.ok(p.modular_arithmetic>=.55);
 assert.equal(p.mass_points,0);
});
test('discoverTechniques parses jev probabilities and falls back when missing',async()=>{
 const {discoverTechniques,TECHNIQUES}=await import('./capabilities.js');
 const jev=async(state,questions)=>{assert.ok(state.query);return Object.fromEntries(Object.entries(questions).map(([k,q])=>[k,q.instructions.includes('Shoelace')?.93:.04]));};
 const p=await discoverTechniques('find the polygon area',jev,[]);
 assert.equal(p.shoelace,.93);
 assert.ok(Object.keys(p).length===TECHNIQUES.length);
 const empty=await discoverTechniques('shoelace formula area',async()=>({}),[]);
 assert.ok(empty.shoelace>=.55);
});
test('techniqueRank ranks documents mentioning the selected technique',async()=>{
 const {techniqueRank}=await import('./capabilities.js');
 const docs2=[{id:'a',content:'mass points on triangle cevian ratio'},{id:'b',content:'polynomial roots vieta sum product'},{id:'c',content:'banana bread recipe'}];
 const ex2=indexDocs(enhancedDocs(docs2));
 const rows=techniqueRank(ex2,'q',{mass_points:.9},[],10);
 assert.deepEqual(rows.map(r=>r.id),['a']);
 assert.deepEqual(techniqueRank(ex2,'q',{mass_points:.1},[],10),[]);
});
test('generatePools technique arm adds technique candidates after the base pool',async()=>{
 const {generatePools}=await import('./isolate.js');
 const docs2=[...Array.from({length:6},(_,i)=>({id:'filler'+i,content:'alpha beta'})),{id:'techdoc',content:'shoelace formula polygon area coordinates'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2));
 const {pools}=generatePools(idx2,ex2,'alpha beta',[],probs,{baseSize:2,budget:5,techProbs:{shoelace:.9}});
 assert.ok(pools.techniques.some(r=>r.id==='techdoc'));
 assert.deepEqual(pools.techniques.slice(0,2).map(r=>r.id),pools.bm25_100.map(r=>r.id));
 assert.equal(pools.techniques.length,5);
});
test('runQuery discovers techniques when asked and judges the techniques arm',async()=>{
 const {setActiveArms,runQuery}=await import('./isolate.js');
 const docs2=[{id:'a',content:'alpha beta'},{id:'b',content:'shoelace formula polygon area coordinates'},{id:'c',content:'delta epsilon'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2));
 const e2={id:'q',query:'alpha beta',gold_ids:['b'],excluded_ids:[]};
 setActiveArms(['techniques']);
 try{
  let techQuestions=0;
  const jev=async(state,questions,log)=>{const ks=Object.keys(questions);log.push({count:ks.length});
   if(ks[0].startsWith('t')){techQuestions+=ks.length;return Object.fromEntries(ks.map(k=>[k,questions[k].instructions.includes('Shoelace')?.95:.03]));}
   return Object.fromEntries(state.candidates.map((c,i)=>['d'+i,c.text.includes('shoelace')?.9:.1]));};
  const r=await runQuery(idx2,ex2,e2,jev,{probs,baseSize:2,budget:3,techDiscovery:true});
  assert.ok(techQuestions>0);
  assert.ok(r.arms.techniques.candidateIds.includes('b'));
  assert.equal(r.arms.techniques.metrics.ndcg10,1);
 }finally{setActiveArms(ARMS);}
});
test('chunkRescueRows respects count and character budget',async()=>{
 const {chunkRescueRows,RESCUE_MAX_CHARS}=await import('./isolate.js');
 assert.equal(RESCUE_MAX_CHARS,400000);
 const big='x'.repeat(150000);
 const docs2=[{id:'a',content:big},{id:'b',content:big},{id:'c',content:big},{id:'d',content:'small'},{id:'e',content:'small'}];
 const idx2=indexDocs(docs2);
 const rows=['a','b','c','d','e'].map(id=>({id}));
 assert.deepEqual(chunkRescueRows(idx2,rows,16,RESCUE_MAX_CHARS).map(c=>c.map(r=>r.id)),[['a','b'],['c','d','e']]);
 assert.deepEqual(chunkRescueRows(idx2,rows,2,RESCUE_MAX_CHARS).map(c=>c.map(r=>r.id)),[['a','b'],['c','d'],['e']]);
});
test('lexical_rescue arms without lexical_coverage fall back to the lexical pool',async()=>{
 const {buildCoverageIndex,generatePools}=await import('./isolate.js');
 const docs2=[{id:'d/a.txt',content:'alpha beta'},{id:'d/b.txt',content:'alpha gamma'}];
 const idx2=indexDocs(docs2),ex2=indexDocs(enhancedDocs(docs2)),cov=buildCoverageIndex(docs2);
 const {pools,fallback}=generatePools(idx2,ex2,'alpha beta',[],probs,{baseSize:1,budget:2,coverage:cov,coverageSize:2});
 assert.equal(pools.lexical_rescue,pools.lexical);
 assert.equal(fallback.lexical_rescue,0);
});
